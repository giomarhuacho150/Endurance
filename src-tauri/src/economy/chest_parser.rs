use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};

use crate::core::i18n::Language;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChestMovementKind {
    Deposit,
    Withdrawal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChestWindowKind {
    DepositBurst,
    ClearingSweep,
    WithdrawalOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChestDetectedWindow {
    pub id: String,
    pub kind: ChestWindowKind,
    /// Inclusive UTC start (`YYYY-MM-DD HH:MM:SS`).
    pub start_utc: String,
    /// Inclusive UTC end (`YYYY-MM-DD HH:MM:SS`).
    pub end_utc: String,
    pub entry_count: usize,
    pub player_count: usize,
    pub depositor_count: usize,
    pub total_deposits: i64,
    pub total_withdrawals: i64,
    pub primary_player: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChestLogEntry {
    pub timestamp: String,
    pub player: String,
    pub item_name: String,
    pub enchantment: u8,
    pub quality: u8,
    /// Positive for deposits, negative for withdrawals.
    pub amount: i64,
    pub kind: ChestMovementKind,
    pub raw_line: usize,
    #[serde(default)]
    pub clearing_sweep: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChestParseResult {
    pub entries: Vec<ChestLogEntry>,
    pub detected_language: Option<Language>,
    pub total_deposits: i64,
    pub total_withdrawals: i64,
    pub warnings: Vec<String>,
    /// Present only when a UTC time filter was applied to the pasted log.
    #[serde(default)]
    pub time_filter: Option<ChestTimeFilterSummary>,
    /// Smartly clustered time windows detected across the full pasted log.
    #[serde(default)]
    pub detected_windows: Vec<ChestDetectedWindow>,
    /// Recommended main deposit burst ID for automatic caller selection.
    #[serde(default)]
    pub recommended_window_id: Option<String>,
}

/// UTC date/time window applied to a pasted Chest Log so stale movements
/// (e.g. yesterday's deposits) or post-run clearing sweeps are discarded automatically.
///
/// Relative presets (`LastHours`) are anchored to the most recent dated movement
/// in the pasted log, so the result is deterministic and independent of the
/// local clock or of how long after the content the log was copied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ChestTimeFilter {
    #[default]
    All,
    LastHours {
        hours: u32,
    },
    /// Absolute UTC start: `HH:MM` (latest occurrence at or before the newest
    /// movement) or a full `YYYY-MM-DD HH:MM[:SS]` / `YYYY-MM-DDTHH:MM` datetime.
    SinceUtc {
        time: String,
    },
    /// Inclusive UTC range `[start, end]`, accepting full timestamps or `HH:MM[:SS]`.
    RangeUtc {
        #[serde(default)]
        start: Option<String>,
        #[serde(default)]
        end: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChestTimeFilterSummary {
    pub total_entries: usize,
    pub kept_entries: usize,
    pub discarded_entries: usize,
    /// Movements whose timestamp could not be parsed; they are always kept.
    pub undated_entries: usize,
    /// Inclusive UTC window start (`YYYY-MM-DD HH:MM`), when a window applies.
    pub window_start_utc: Option<String>,
    /// Inclusive UTC window end (`YYYY-MM-DD HH:MM`), when an upper bound applies.
    #[serde(default)]
    pub window_end_utc: Option<String>,
    /// Newest dated movement found in the log (`YYYY-MM-DD HH:MM`).
    pub latest_entry_utc: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuildMemberEntry {
    pub name: String,
    pub rank: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalLootEvent {
    pub timestamp: String,
    pub epoch_secs: Option<i64>,
    pub player: String,
    pub player_guild: Option<String>,
    pub player_alliance: Option<String>,
    pub item_id: Option<String>,
    pub item_name: String,
    pub enchantment: u8,
    /// Legacy exports omit quality. Zero is unknown, not Normal.
    #[serde(default)]
    pub quality: u8,
    pub quantity: i64,
    pub looted_from: Option<String>,
    pub estimated_value: i64,
    pub caller_source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalLootParseResult {
    pub events: Vec<ExternalLootEvent>,
    pub detected_format: String,
    pub warnings: Vec<String>,
}

/// Normalizes text for case-, whitespace-, and diacritic-insensitive matching (ES/EN).
pub fn normalize_key(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.trim().chars() {
        let mapped = match ch {
            '\u{0300}'..='\u{036f}' | '\u{200b}' | '\u{feff}' => continue,
            'á' | 'à' | 'ä' | 'â' | 'Á' | 'À' | 'Ä' | 'Â' => 'a',
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'Ó' | 'Ò' | 'Ö' | 'Ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
            'ñ' | 'Ñ' => 'n',
            '’' | '‘' | '`' => '\'',
            _ => ch.to_ascii_lowercase(),
        };
        if mapped.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(mapped);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

pub fn extract_enchantment_from_item_id(item_id: &str) -> u8 {
    crate::api::catalog::parse_enchantment_from_item_id(item_id)
}

pub fn parse_timestamp_epoch(raw: &str) -> Option<i64> {
    let cleaned = raw.trim().trim_matches('"');
    if cleaned.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(cleaned) {
        return Some(dt.timestamp());
    }
    parse_naive_utc(cleaned).map(|ndt| ndt.and_utc().timestamp())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SlashDateOrder {
    DayFirst,
    MonthFirst,
}

fn detect_slash_date_order(entries: &[ChestLogEntry]) -> SlashDateOrder {
    let mut day_first_votes = 0usize;
    let mut month_first_votes = 0usize;

    for entry in entries {
        let cleaned = entry.timestamp.trim().trim_matches('"');
        let Some(date_part) = cleaned.split_whitespace().next() else {
            continue;
        };
        let mut parts = date_part.split('/');
        let (Some(a), Some(b), Some(c)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if parts.next().is_some() || c.len() != 4 {
            continue;
        }
        let (Ok(first), Ok(second), Ok(_year)) =
            (a.parse::<u32>(), b.parse::<u32>(), c.parse::<u32>())
        else {
            continue;
        };
        if first > 12 && (1..=12).contains(&second) {
            day_first_votes += 1;
        } else if second > 12 && (1..=12).contains(&first) {
            month_first_votes += 1;
        }
    }

    // Albion uses MM/DD even with a Spanish header. Keep legacy DD/MM
    // exports when the log contains evidence for that order.
    if day_first_votes > month_first_votes {
        SlashDateOrder::DayFirst
    } else {
        SlashDateOrder::MonthFirst
    }
}

/// Parses the timestamp layouts produced by the Albion client (ES/EN, 24h and
/// 12h AM/PM) and common CSV exports. Values are interpreted as UTC.
fn parse_naive_utc_with_order(cleaned: &str, order: SlashDateOrder) -> Option<NaiveDateTime> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(cleaned) {
        return Some(dt.naive_utc());
    }
    const UNAMBIGUOUS: [&str; 12] = [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%d.%m.%Y %H:%M:%S",
        "%d.%m.%Y %H:%M",
        "%d-%m-%Y %H:%M:%S",
        "%Y.%m.%d %H:%M:%S",
        "%Y.%m.%d %H:%M",
    ];
    if let Some(dt) = UNAMBIGUOUS
        .iter()
        .find_map(|fmt| NaiveDateTime::parse_from_str(cleaned, fmt).ok())
    {
        return Some(dt);
    }
    const DAY_FIRST: [&str; 4] = [
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%d/%m/%Y %I:%M:%S %p",
        "%d/%m/%Y %I:%M %p",
    ];
    const MONTH_FIRST: [&str; 4] = [
        "%m/%d/%Y %H:%M:%S",
        "%m/%d/%Y %H:%M",
        "%m/%d/%Y %I:%M:%S %p",
        "%m/%d/%Y %I:%M %p",
    ];
    let (primary, secondary) = match order {
        SlashDateOrder::DayFirst => (&DAY_FIRST, &MONTH_FIRST),
        SlashDateOrder::MonthFirst => (&MONTH_FIRST, &DAY_FIRST),
    };
    primary
        .iter()
        .chain(secondary.iter())
        .find_map(|fmt| NaiveDateTime::parse_from_str(cleaned, fmt).ok())
}

fn parse_naive_utc(cleaned: &str) -> Option<NaiveDateTime> {
    parse_naive_utc_with_order(cleaned, SlashDateOrder::DayFirst)
}

fn format_utc_minute(ndt: NaiveDateTime) -> String {
    ndt.format("%Y-%m-%d %H:%M").to_string()
}

fn format_utc_second(ndt: NaiveDateTime) -> String {
    ndt.format("%Y-%m-%d %H:%M:%S").to_string()
}

fn parse_clock_time(raw: &str) -> Option<(NaiveTime, bool)> {
    if let Ok(t) = NaiveTime::parse_from_str(raw, "%H:%M:%S") {
        return Some((t, true));
    }
    ["%H:%M", "%H.%M", "%Hh%M"]
        .iter()
        .find_map(|fmt| NaiveTime::parse_from_str(raw, fmt).ok())
        .map(|t| (t, false))
}

fn datetime_input_has_seconds(raw: &str) -> bool {
    // Matches HH:MM:SS inside ISO or space-separated timestamps.
    let bytes = raw.as_bytes();
    bytes.windows(8).any(|w| {
        w[0].is_ascii_digit()
            && w[1].is_ascii_digit()
            && w[2] == b':'
            && w[3].is_ascii_digit()
            && w[4].is_ascii_digit()
            && w[5] == b':'
            && w[6].is_ascii_digit()
            && w[7].is_ascii_digit()
    })
}

fn is_pure_clearing_sweep(slice: &[(NaiveDateTime, &ChestLogEntry)]) -> bool {
    let mut deposits = 0_i64;
    let mut withdrawals = 0_i64;
    let mut withdrawal_rows = 0_usize;
    let mut by_player: HashMap<String, i64> = HashMap::new();

    for (_, entry) in slice {
        if entry.amount > 0 {
            deposits = deposits.saturating_add(entry.amount);
        } else if entry.amount < 0 {
            let abs = entry.amount.saturating_abs();
            withdrawals = withdrawals.saturating_add(abs);
            withdrawal_rows += 1;
            let key = normalize_key(&entry.player);
            let slot = by_player.entry(key).or_default();
            *slot = slot.saturating_add(abs);
        }
    }

    if deposits > 0 {
        return false;
    }
    let bulk_volume = (withdrawals >= 5 && withdrawal_rows >= 3)
        || (withdrawals >= 10 && withdrawal_rows >= 2);
    if !bulk_volume {
        return false;
    }
    let max_player = by_player.values().copied().max().unwrap_or(0);
    max_player.saturating_mul(4) >= withdrawals.saturating_mul(3)
}

fn build_detected_window(
    index: usize,
    slice: &[(NaiveDateTime, &ChestLogEntry)],
) -> Option<ChestDetectedWindow> {
    let start = slice.first()?.0;
    let end = slice.last()?.0;

    let mut players: HashSet<String> = HashSet::new();
    let mut depositors: HashSet<String> = HashSet::new();
    let mut deposits_by_player: HashMap<String, (String, i64)> = HashMap::new();
    let mut withdrawals_by_player: HashMap<String, (String, i64)> = HashMap::new();
    let mut total_deposits = 0_i64;
    let mut total_withdrawals = 0_i64;
    let mut withdrawal_rows = 0_usize;

    for (_, entry) in slice {
        let key = normalize_key(&entry.player);
        players.insert(key.clone());
        if entry.amount > 0 {
            total_deposits = total_deposits.saturating_add(entry.amount);
            depositors.insert(key.clone());
            let slot = deposits_by_player
                .entry(key)
                .or_insert_with(|| (entry.player.clone(), 0));
            slot.1 = slot.1.saturating_add(entry.amount);
        } else if entry.amount < 0 {
            let abs = entry.amount.saturating_abs();
            total_withdrawals = total_withdrawals.saturating_add(abs);
            withdrawal_rows += 1;
            let slot = withdrawals_by_player
                .entry(key)
                .or_insert_with(|| (entry.player.clone(), 0));
            slot.1 = slot.1.saturating_add(abs);
        }
    }

    let top_withdrawer = withdrawals_by_player
        .values()
        .max_by_key(|(_, qty)| *qty)
        .cloned();
    let top_depositor = deposits_by_player
        .values()
        .max_by_key(|(_, qty)| *qty)
        .cloned();

    let dominant_withdrawer_ratio = top_withdrawer
        .as_ref()
        .is_some_and(|(_, qty)| qty.saturating_mul(4) >= total_withdrawals.saturating_mul(3));

    let is_clearing_sweep = dominant_withdrawer_ratio
        && ((total_withdrawals >= 5
            && withdrawal_rows >= 3
            && total_withdrawals >= total_deposits.saturating_mul(3))
            || (total_deposits == 0 && total_withdrawals >= 10 && withdrawal_rows >= 2));

    let kind = if is_clearing_sweep {
        ChestWindowKind::ClearingSweep
    } else if total_deposits > 0 {
        ChestWindowKind::DepositBurst
    } else {
        ChestWindowKind::WithdrawalOnly
    };

    let primary_player = match kind {
        ChestWindowKind::ClearingSweep | ChestWindowKind::WithdrawalOnly => {
            top_withdrawer.map(|(name, _)| name)
        }
        ChestWindowKind::DepositBurst => top_depositor.map(|(name, _)| name),
    };

    Some(ChestDetectedWindow {
        id: format!("w-{}-{}", index.checked_add(1)?, start.format("%Y%m%d%H%M%S")),
        kind,
        start_utc: format_utc_second(start),
        end_utc: format_utc_second(end),
        entry_count: slice.len(),
        player_count: players.len(),
        depositor_count: depositors.len(),
        total_deposits,
        total_withdrawals,
        primary_player,
    })
}

/// Recommends the best deposit burst for a caller, either matching a live/recorded
/// party session's UTC timeframe or selecting the most recent main deposit burst
/// (automatically excluding post-run clearing sweeps and stray unrelated deposits).
pub fn recommend_window_for_session(
    windows: &[ChestDetectedWindow],
    session_anchor_epoch: Option<i64>,
) -> Option<String> {
    let deposit_bursts: Vec<&ChestDetectedWindow> = windows
        .iter()
        .filter(|w| w.kind == ChestWindowKind::DepositBurst)
        .collect();

    if deposit_bursts.is_empty() {
        return windows.last().map(|w| w.id.clone());
    }

    if let Some(anchor) = session_anchor_epoch {
        let mut best: Option<(&ChestDetectedWindow, i64)> = None;
        for &w in &deposit_bursts {
            let (Some(start), Some(end)) = (
                parse_timestamp_epoch(&w.start_utc),
                parse_timestamp_epoch(&w.end_utc),
            ) else {
                continue;
            };
            // Distance to the session timeframe [anchor - 15m, anchor + 90m].
            let dist = start.saturating_sub(anchor.saturating_add(5_400))
                .max(anchor.saturating_sub(900).saturating_sub(end))
                .max(0);
            if dist > 21_600 {
                continue;
            }
            let replace = match best {
                None => true,
                Some((prev, prev_dist)) => {
                    dist < prev_dist
                        || (dist == prev_dist && w.depositor_count > prev.depositor_count)
                        || (dist == prev_dist
                            && w.depositor_count == prev.depositor_count
                            && w.end_utc > prev.end_utc)
                }
            };
            if replace {
                best = Some((w, dist));
            }
        }
        if let Some((w, _)) = best {
            return Some(w.id.clone());
        }
    }

    let max_depositors = deposit_bursts
        .iter()
        .map(|w| w.depositor_count)
        .max()
        .unwrap_or(0);

    let main_bursts: Vec<&ChestDetectedWindow> = deposit_bursts
        .iter()
        .copied()
        .filter(|w| {
            if max_depositors >= 3 {
                w.depositor_count >= 2
                    && (w.depositor_count >= max_depositors.div_ceil(2) || w.depositor_count >= 3)
            } else if max_depositors == 2 {
                w.depositor_count == 2
            } else {
                true
            }
        })
        .collect();

    let candidates = if main_bursts.is_empty() {
        &deposit_bursts
    } else {
        &main_bursts
    };

    candidates
        .iter()
        .max_by(|a, b| {
            a.end_utc
                .cmp(&b.end_utc)
                .then_with(|| a.depositor_count.cmp(&b.depositor_count))
                .then_with(|| a.total_deposits.cmp(&b.total_deposits))
        })
        .map(|w| w.id.clone())
}

fn detect_chest_windows(
    stamped: &[(ChestLogEntry, Option<NaiveDateTime>)],
) -> (Vec<ChestDetectedWindow>, Option<String>, HashSet<usize>) {
    let mut dated: Vec<(NaiveDateTime, usize, &ChestLogEntry)> = stamped
        .iter()
        .enumerate()
        .filter_map(|(idx, (entry, ts))| ts.map(|dt| (dt, idx, entry)))
        .collect();

    if dated.is_empty() {
        return (Vec::new(), None, HashSet::new());
    }

    dated.sort_by_key(|(ts, idx, _)| (*ts, *idx));

    // Pass 1: macro time-gap clustering (splits unrelated sessions >= 15 minutes apart,
    // preserving midnight UTC rollovers cleanly because comparisons use full NaiveDateTime).
    let mut macro_groups: Vec<Vec<(NaiveDateTime, &ChestLogEntry)>> = Vec::new();
    for (ts, _, entry) in dated {
        let start_new = macro_groups
            .last()
            .and_then(|g| g.last())
            .is_some_and(|(prev_ts, _)| ts.signed_duration_since(*prev_ts) >= Duration::minutes(15));
        if start_new || macro_groups.is_empty() {
            macro_groups.push(vec![(ts, entry)]);
        } else if let Some(last) = macro_groups.last_mut() {
            last.push((ts, entry));
        }
    }

    // Pass 2: detach post-run bulk chest-clearing sweeps (e.g. an officer emptying
    // the chest 2–10 minutes after deposits finish) without splitting interleaved rat pulls.
    let mut final_groups: Vec<Vec<(NaiveDateTime, &ChestLogEntry)>> = Vec::new();
    for group in macro_groups {
        let mut sub_runs: Vec<Vec<(NaiveDateTime, &ChestLogEntry)>> = Vec::new();
        for item in group {
            let split_sub = sub_runs
                .last()
                .and_then(|sub| sub.last())
                .is_some_and(|(prev_ts, prev_entry)| {
                    let gap = item.0.signed_duration_since(*prev_ts);
                    gap >= Duration::seconds(90)
                        || (gap >= Duration::seconds(45)
                            && (prev_entry.amount > 0) != (item.1.amount > 0))
                });
            if split_sub || sub_runs.is_empty() {
                sub_runs.push(vec![item]);
            } else if let Some(last) = sub_runs.last_mut() {
                last.push(item);
            }
        }

        // Merge consecutive sub-runs back together UNLESS one is a pure clearing sweep
        // adjacent to a deposit run.
        let mut merged: Vec<Vec<(NaiveDateTime, &ChestLogEntry)>> = Vec::new();
        let mut has_deposits = false;
        for run in sub_runs {
            let run_has_deposits = run.iter().any(|(_, e)| e.amount > 0);
            // Only inspect a growing withdrawal run when it meets a deposit.
            // Re-scanning it on every row makes long pastes quadratic.
            let should_merge = merged.last().is_some_and(|prev| {
                !((!has_deposits && run_has_deposits && is_pure_clearing_sweep(prev))
                    || (has_deposits && !run_has_deposits && is_pure_clearing_sweep(&run)))
            });
            if should_merge {
                has_deposits |= run_has_deposits;
                if let Some(last) = merged.last_mut() {
                    last.extend(run);
                }
            } else {
                has_deposits = run_has_deposits;
                merged.push(run);
            }
        }
        final_groups.extend(merged);
    }

    // Tag the original lines before filtering. This keeps ambiguous slash
    // dates and adjacent, unrelated withdrawals out of the officer's sweep.
    let mut windows = Vec::new();
    let mut cleared = HashSet::new();
    for (idx, group) in final_groups.iter().enumerate() {
        let Some(window) = build_detected_window(idx, group) else { continue };
        if window.kind == ChestWindowKind::ClearingSweep {
            if let Some(player) = window.primary_player.as_deref().map(normalize_key) {
                for (_, entry) in group {
                    if entry.amount < 0 && normalize_key(&entry.player) == player {
                        cleared.insert(entry.raw_line);
                    }
                }
            }
        }
        windows.push(window);
    }
    let recommended = recommend_window_for_session(&windows, None);
    (windows, recommended, cleared)
}

/// Resolves the inclusive UTC start of the filter window, anchored to the newest
/// dated movement. Returns `Ok(None)` when no window applies.
pub fn resolve_chest_window_start(
    filter: &ChestTimeFilter,
    latest: Option<NaiveDateTime>,
) -> Result<Option<NaiveDateTime>, String> {
    resolve_chest_window_bounds(filter, latest, SlashDateOrder::DayFirst).map(|(start, _)| start)
}

fn resolve_chest_window_bounds(
    filter: &ChestTimeFilter,
    latest: Option<NaiveDateTime>,
    order: SlashDateOrder,
) -> Result<(Option<NaiveDateTime>, Option<NaiveDateTime>), String> {
    match filter {
        ChestTimeFilter::All => Ok((None, None)),
        ChestTimeFilter::LastHours { hours } => {
            if *hours == 0 {
                return Ok((None, None));
            }
            Ok((
                latest.and_then(|anchor| {
                    anchor.checked_sub_signed(Duration::hours(i64::from(*hours)))
                }),
                None,
            ))
        }
        ChestTimeFilter::SinceUtc { time } => {
            let raw = time.trim();
            if raw.is_empty() {
                return Ok((None, None));
            }
            if let Some(full) = parse_naive_utc_with_order(raw, order) {
                return Ok((Some(full), None));
            }
            let (clock, _) = parse_clock_time(raw)
                .ok_or_else(|| format!("Hora UTC inválida '{raw}' (usa HH:MM)"))?;
            let Some(anchor) = latest else {
                return Ok((None, None));
            };
            let same_day = anchor.date().and_time(clock);
            let start = if same_day > anchor {
                same_day
                    .checked_sub_signed(Duration::days(1))
                    .ok_or_else(|| "Fecha UTC fuera de rango".to_string())?
            } else {
                same_day
            };
            Ok((Some(start), None))
        }
        ChestTimeFilter::RangeUtc { start, end } => {
            let start_raw = start.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let end_raw = end.as_deref().map(str::trim).filter(|s| !s.is_empty());
            if start_raw.is_none() && end_raw.is_none() {
                return Ok((None, None));
            }

            let parsed_start_full =
                start_raw.and_then(|raw| parse_naive_utc_with_order(raw, order));
            let parsed_end_full = end_raw.and_then(|raw| {
                parse_naive_utc_with_order(raw, order).map(|dt| {
                    if datetime_input_has_seconds(raw) {
                        dt
                    } else {
                        dt.checked_add_signed(Duration::seconds(59)).unwrap_or(NaiveDateTime::MAX)
                    }
                })
            });

            let parsed_start_clock = match (start_raw, parsed_start_full) {
                (Some(raw), None) => Some(
                    parse_clock_time(raw)
                        .ok_or_else(|| format!("Hora UTC inválida '{raw}' (usa HH:MM)"))?,
                ),
                _ => None,
            };
            let parsed_end_clock = match (end_raw, parsed_end_full) {
                (Some(raw), None) => Some(
                    parse_clock_time(raw)
                        .ok_or_else(|| format!("Hora UTC inválida '{raw}' (usa HH:MM)"))?,
                ),
                _ => None,
            };

            let end_dt = match (parsed_end_full, parsed_end_clock) {
                (Some(dt), _) => Some(dt),
                (None, Some((clock, has_secs))) => {
                    let Some(anchor) = parsed_start_full.or(latest) else {
                        return Ok((parsed_start_full, None));
                    };
                    let extra = if has_secs {
                        Duration::zero()
                    } else {
                        Duration::seconds(59)
                    };
                    let same_day = anchor.date().and_time(clock).checked_add_signed(extra)
                        .ok_or("Fecha UTC fuera de rango")?;
                    if let Some(s_full) = parsed_start_full {
                        if same_day < s_full {
                            Some(same_day.checked_add_signed(Duration::days(1))
                                .ok_or("Fecha UTC fuera de rango")?)
                        } else {
                            Some(same_day)
                        }
                    } else if let Some(lat) = latest {
                        if anchor.date().and_time(clock).signed_duration_since(lat) > Duration::hours(12) {
                            same_day.checked_sub_signed(Duration::days(1))
                        } else {
                            Some(same_day)
                        }
                    } else {
                        Some(same_day)
                    }
                }
                (None, None) => None,
            };

            let start_dt = match (parsed_start_full, parsed_start_clock) {
                (Some(dt), _) => Some(dt),
                (None, Some((clock, _))) => {
                    let Some(anchor) = end_dt.or(latest) else {
                        return Ok((None, end_dt));
                    };
                    let same_day = anchor.date().and_time(clock);
                    if same_day > anchor {
                        same_day.checked_sub_signed(Duration::days(1))
                    } else {
                        Some(same_day)
                    }
                }
                (None, None) => None,
            };

            Ok((start_dt, end_dt))
        }
    }
}

/// Applies a UTC time window to a parsed Chest Log, discarding movements outside
/// the window and recomputing deposit/withdrawal totals while preserving the full
/// set of detected windows so callers can switch bursts in one click.
/// Movements with an unparseable timestamp are kept and counted separately.
pub fn apply_chest_time_filter(
    mut result: ChestParseResult,
    filter: &ChestTimeFilter,
) -> ChestParseResult {
    let entries = std::mem::take(&mut result.entries);
    let order = detect_slash_date_order(&entries);
    let stamped: Vec<(ChestLogEntry, Option<NaiveDateTime>)> = entries
        .into_iter()
        .map(|entry| {
            let ts = parse_naive_utc_with_order(entry.timestamp.trim().trim_matches('"'), order);
            (entry, ts)
        })
        .collect();

    let (detected_windows, recommended_window_id, cleared) = detect_chest_windows(&stamped);
    let total_entries = stamped.len();
    let undated_entries = stamped.iter().filter(|(_, ts)| ts.is_none()).count();
    let latest = stamped.iter().filter_map(|(_, ts)| *ts).max();

    let (window_start, window_end) = match resolve_chest_window_bounds(filter, latest, order) {
        Ok(bounds) => bounds,
        Err(msg) => {
            result.warnings.push(msg);
            (None, None)
        }
    };

    let kept: Vec<ChestLogEntry> = stamped
        .into_iter()
        .filter(|(_, ts)| match ts {
            Some(ts) => {
                let after_start = window_start.is_none_or(|start| *ts >= start);
                let before_end = window_end.is_none_or(|end| *ts <= end);
                after_start && before_end
            }
            None => true,
        })
        .map(|(mut entry, stamp)| {
            // The audit compares withdrawal timestamps without the original page.
            if let Some(stamp) = stamp.filter(|_| entry.timestamp.contains('/')) {
                entry.timestamp = format_utc_second(stamp);
            }
            entry.clearing_sweep = cleared.contains(&entry.raw_line);
            entry
        })
        .collect();

    result.total_deposits = kept
        .iter()
        .filter(|e| e.amount > 0)
        .map(|e| e.amount)
        .fold(0_i64, i64::saturating_add);
    result.total_withdrawals = kept
        .iter()
        .filter(|e| e.amount < 0)
        .map(|e| e.amount.saturating_abs())
        .fold(0_i64, i64::saturating_add);
    result.time_filter = Some(ChestTimeFilterSummary {
        total_entries,
        kept_entries: kept.len(),
        discarded_entries: total_entries.saturating_sub(kept.len()),
        undated_entries,
        window_start_utc: window_start.map(format_utc_minute),
        window_end_utc: window_end.map(format_utc_minute),
        latest_entry_utc: latest.map(format_utc_minute),
    });
    result.detected_windows = detected_windows;
    result.recommended_window_id = recommended_window_id;
    result.entries = kept;
    result
}

/// Parses a Chest Log and applies the optional UTC time window in one step.
pub fn parse_chest_log_filtered(raw: &str, filter: &ChestTimeFilter) -> ChestParseResult {
    apply_chest_time_filter(parse_chest_rows(raw), filter)
}


fn detect_delimiter(sample_lines: &[&str]) -> char {
    let candidates = ['\t', ';', ','];
    let mut best = '\t';
    let mut best_score = 0usize;

    for &delim in &candidates {
        let mut score = 0usize;
        for line in sample_lines.iter().take(5) {
            let count = split_delimited_fields(line, delim).len();
            if count >= 4 {
                score = score.saturating_add(count);
            }
        }
        if score > best_score {
            best_score = score;
            best = delim;
        }
    }
    best
}

fn split_delimited_fields(line: &str, delim: char) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '"' {
            if in_quotes && chars.peek() == Some(&'"') {
                current.push('"');
                chars.next();
            } else {
                in_quotes = !in_quotes;
            }
        } else if ch == delim && !in_quotes {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    fields.push(current.trim().to_string());
    fields
}

fn parse_signed_i64(raw: &str) -> Option<i64> {
    let cleaned = raw
        .trim()
        .trim_matches('"')
        .replace([' ', '\u{00a0}'], "")
        .replace('−', "-")
        .replace(',', "");
    if cleaned.is_empty() {
        return None;
    }
    cleaned.parse::<i64>().ok()
}

fn parse_u8_clamped(raw: &str, default: u8) -> u8 {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return default;
    }
    let normalized = normalize_key(trimmed);
    match normalized.as_str() {
        "normal" => 1,
        "good" | "bueno" | "buena" => 2,
        "outstanding" | "notable" => 3,
        "excellent" | "excelente" | "sobresaliente" => 4,
        "masterpiece" | "obra maestra" => 5,
        _ => trimmed
            .trim_start_matches('@')
            .trim_start_matches('.')
            .parse::<u8>()
            .unwrap_or(default),
    }
}

#[derive(Debug, Default)]
struct ChestHeaderMap {
    date: Option<usize>,
    player: Option<usize>,
    item: Option<usize>,
    enchantment: Option<usize>,
    quality: Option<usize>,
    amount: Option<usize>,
    action: Option<usize>,
    language: Option<Language>,
}

fn detect_chest_header(cols: &[String]) -> Option<ChestHeaderMap> {
    let mut map = ChestHeaderMap::default();
    let mut es_hits = 0usize;
    let mut en_hits = 0usize;

    for (idx, col) in cols.iter().enumerate() {
        let key = normalize_key(col);
        match key.as_str() {
            "date" | "timestamp" | "time" | "datetime" => {
                map.date = Some(idx);
                en_hits += 1;
            }
            "fecha" | "hora" | "fecha y hora" => {
                map.date = Some(idx);
                es_hits += 1;
            }
            "player" | "member" | "character" | "user" => {
                map.player = Some(idx);
                en_hits += 1;
            }
            "jugador" | "miembro" | "personaje" | "usuario" => {
                map.player = Some(idx);
                es_hits += 1;
            }
            "item" | "item name" | "object" => {
                map.item = Some(idx);
                en_hits += 1;
            }
            "objeto" | "articulo" | "nombre del objeto" => {
                map.item = Some(idx);
                es_hits += 1;
            }
            "enchantment" | "enchant" | "tier" => {
                map.enchantment = Some(idx);
                en_hits += 1;
            }
            "encantamiento" | "encanto" => {
                map.enchantment = Some(idx);
                es_hits += 1;
            }
            "quality" => {
                map.quality = Some(idx);
                en_hits += 1;
            }
            "calidad" => {
                map.quality = Some(idx);
                es_hits += 1;
            }
            "amount" | "quantity" | "qty" | "count" => {
                map.amount = Some(idx);
                en_hits += 1;
            }
            "cantidad" | "monto" | "unidades" => {
                map.amount = Some(idx);
                es_hits += 1;
            }
            "action" | "type" => {
                map.action = Some(idx);
                en_hits += 1;
            }
            "accion" | "tipo" => {
                map.action = Some(idx);
                es_hits += 1;
            }
            _ => {}
        }
    }

    if map.player.is_some() && map.item.is_some() && map.amount.is_some() {
        map.language = if es_hits > en_hits {
            Some(Language::Es)
        } else if en_hits > 0 {
            Some(Language::En)
        } else {
            None
        };
        Some(map)
    } else {
        None
    }
}

/// Parses Albion Online Chest Log pasted via Ctrl+V (EN and ES formats, TSV/CSV, optional header).
pub fn parse_chest_log(raw: &str) -> ChestParseResult {
    let mut result = parse_chest_log_filtered(raw, &ChestTimeFilter::All);
    result.time_filter = None;
    result
}

fn parse_chest_rows(raw: &str) -> ChestParseResult {
    let cleaned_input = raw.trim_start_matches('\u{feff}');
    let non_empty_lines: Vec<(usize, &str)> = cleaned_input
        .lines()
        .enumerate()
        .map(|(i, line)| (i + 1, line.trim()))
        .filter(|(_, line)| !line.is_empty())
        .collect();

    let Some(&(_, first_line)) = non_empty_lines.first() else {
        return ChestParseResult {
            entries: Vec::new(),
            detected_language: None,
            total_deposits: 0,
            total_withdrawals: 0,
            warnings: Vec::new(),
            time_filter: None,
            detected_windows: Vec::new(),
            recommended_window_id: None,
        };
    };

    let sample: Vec<&str> = non_empty_lines.iter().take(5).map(|(_, l)| *l).collect();
    let delim = detect_delimiter(&sample);

    let first_cols = split_delimited_fields(first_line, delim);
    let (mut header_map, start_idx) = match detect_chest_header(&first_cols) {
        Some(map) => (Some(map), 1usize),
        None => (None, 0usize),
    };

    let detected_language = header_map.as_ref().and_then(|h| h.language);
    let mut entries = Vec::new();
    let mut warnings = Vec::new();
    let mut total_deposits = 0i64;
    let mut total_withdrawals = 0i64;

    let mut movements = HashSet::new();
    for &(line_no, line) in non_empty_lines.iter().skip(start_idx) {
        let line = line.trim_start_matches('\u{feff}');
        let cols = split_delimited_fields(line, delim);
        if let Some(header) = detect_chest_header(&cols) {
            header_map = Some(header);
            continue;
        }

        let (timestamp, player, item_name, enchantment, quality, raw_amount, action_str) =
            if let Some(ref map) = header_map {
                let get = |idx: Option<usize>| -> String {
                    idx.and_then(|i| cols.get(i))
                        .cloned()
                        .unwrap_or_default()
                };
                let ts = get(map.date);
                let player = get(map.player);
                let item = get(map.item);
                let ench = parse_u8_clamped(&get(map.enchantment), 0);
                let qual = parse_u8_clamped(&get(map.quality), 0);
                let amt = get(map.amount);
                let action = map.action.and_then(|i| cols.get(i)).cloned();
                (ts, player, item, ench, qual, amt, action)
            } else if let [ts, player, item, enchantment, quality, amount, rest @ ..] = cols.as_slice() {
                (
                    ts.clone(), player.clone(), item.clone(),
                    parse_u8_clamped(enchantment, 0), parse_u8_clamped(quality, 0),
                    amount.clone(), rest.first().cloned(),
                )
            } else if let [ts, player, item, amount, ..] = cols.as_slice() {
                (ts.clone(), player.clone(), item.clone(), 0, 0, amount.clone(), None)
            } else {
                warnings.push(format!(
                    "Línea {line_no}: columnas insuficientes ({} encontradas)",
                    cols.len()
                ));
                continue;
            };

        if player.is_empty() || item_name.is_empty() {
            warnings.push(format!(
                "Línea {line_no}: falta nombre de jugador o de objeto"
            ));
            continue;
        }

        let Some(mut amount) = parse_signed_i64(&raw_amount) else {
            warnings.push(format!(
                "Línea {line_no}: cantidad inválida '{raw_amount}'"
            ));
            continue;
        };

        if let Some(action) = action_str {
            let act_norm = normalize_key(&action);
            if (act_norm.contains("retir")
                || act_norm.contains("withdr")
                || act_norm.contains("took")
                || act_norm == "out")
                && amount > 0
            {
                amount = amount.saturating_neg();
            }
        }

        // Overlapping clipboard pages repeat whole lines. Keep distinct times,
        // signs and qualities, and retain every malformed line for diagnostics.
        if amount == 0 || !movements.insert(line) {
            continue;
        }

        let kind = if amount > 0 {
            total_deposits = total_deposits.saturating_add(amount);
            ChestMovementKind::Deposit
        } else {
            total_withdrawals = total_withdrawals.saturating_add(amount.saturating_abs());
            ChestMovementKind::Withdrawal
        };

        entries.push(ChestLogEntry {
            timestamp,
            player: player.trim().to_string(),
            item_name: item_name.trim().to_string(),
            enchantment: super::chest_items::chest_enchantment(&item_name, enchantment),
            quality: quality.min(5),
            amount,
            kind,
            raw_line: line_no,
            clearing_sweep: false,
        });
    }

    ChestParseResult {
        entries,
        detected_language,
        total_deposits,
        total_withdrawals,
        warnings,
        time_filter: None,
        detected_windows: Vec::new(),
        recommended_window_id: None,
    }
}

/// Parses guild member lists pasted from Albion UI, CSV/TSV, or plain newline/comma lists.
pub fn parse_guild_members(raw: &str) -> Vec<GuildMemberEntry> {
    let cleaned = raw.trim_start_matches('\u{feff}');
    let mut members = Vec::new();
    let mut seen = HashSet::new();

    for (idx, raw_line) in cleaned.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        let delim = if line.contains('\t') {
            Some('\t')
        } else if line.contains(';') {
            Some(';')
        } else if line.contains(',') {
            Some(',')
        } else {
            None
        };

        if let Some(d) = delim {
            let cols = split_delimited_fields(line, d);
            // Comma-separated single line of player names (e.g. "Alice, Bob, Charlie")
            if d == ',' && cleaned.lines().count() == 1 && cols.len() > 2 {
                for name in cols {
                    let trimmed = name.trim();
                    if !trimmed.is_empty() && seen.insert(normalize_key(trimmed)) {
                        members.push(GuildMemberEntry {
                            name: trimmed.to_string(),
                            rank: None,
                        });
                    }
                }
                continue;
            }

            let first_norm = normalize_key(cols.first().map(String::as_str).unwrap_or(""));
            if idx == 0
                && matches!(
                    first_norm.as_str(),
                    "player" | "name" | "member" | "jugador" | "nombre" | "miembro"
                )
            {
                continue;
            }

            if let Some(name) = cols.first().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                let rank = cols
                    .get(1)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                if seen.insert(normalize_key(name)) {
                    members.push(GuildMemberEntry {
                        name: name.to_string(),
                        rank,
                    });
                }
            }
        } else {
            let norm = normalize_key(line);
            if idx == 0 && matches!(norm.as_str(), "player" | "member" | "jugador" | "miembro") {
                continue;
            }
            if seen.insert(norm) {
                members.push(GuildMemberEntry {
                    name: line.to_string(),
                    rank: None,
                });
            }
        }
    }

    members
}

#[derive(Debug, Default)]
struct ExternalHeaderMap {
    timestamp: Option<usize>,
    player: Option<usize>,
    player_guild: Option<usize>,
    player_alliance: Option<usize>,
    item_id: Option<usize>,
    item_name: Option<usize>,
    enchantment: Option<usize>,
    quality: Option<usize>,
    quantity: Option<usize>,
    looted_from: Option<usize>,
    estimated_value: Option<usize>,
    is_ao_loot_logger: bool,
}

fn detect_external_header(cols: &[String]) -> Option<ExternalHeaderMap> {
    let mut map = ExternalHeaderMap::default();
    for (idx, col) in cols.iter().enumerate() {
        let key = normalize_key(col);
        match key.as_str() {
            "timestamp_utc" | "timestamp" | "date" | "fecha" | "time" => {
                map.timestamp = Some(idx);
            }
            "looted_by__name" => {
                map.player = Some(idx);
                map.is_ao_loot_logger = true;
            }
            "looted_by__guild" => {
                map.player_guild = Some(idx);
                map.is_ao_loot_logger = true;
            }
            "looted_by__alliance" => {
                map.player_alliance = Some(idx);
                map.is_ao_loot_logger = true;
            }
            "player" | "player_name" | "jugador" | "looter" | "member" => {
                if map.player.is_none() {
                    map.player = Some(idx);
                }
            }
            "item_id" | "itemid" | "unique_name" => {
                map.item_id = Some(idx);
            }
            "item_name" | "item" | "objeto" | "name" => {
                map.item_name = Some(idx);
            }
            "quality" | "calidad" | "item_quality" => map.quality = Some(idx),
            "enchantment" | "encantamiento" => {
                map.enchantment = Some(idx);
            }
            "quantity" | "amount" | "cantidad" | "qty" => {
                map.quantity = Some(idx);
            }
            "looted_from__name" | "looted_from" | "victim" | "source" => {
                map.looted_from = Some(idx);
            }
            "estimated_value" | "silver_value" | "value" | "valor" | "price" => {
                map.estimated_value = Some(idx);
            }
            _ => {}
        }
    }

    if map.player.is_some() && (map.item_name.is_some() || map.item_id.is_some()) {
        Some(map)
    } else {
        None
    }
}

/// Bridge importer for external logs (AO Loot Logger semicolon/comma CSV or generic CSV).
pub fn parse_external_loot_log(raw: &str, caller_source: &str) -> ExternalLootParseResult {
    let cleaned_input = raw.trim_start_matches('\u{feff}');
    let non_empty_lines: Vec<(usize, &str)> = cleaned_input
        .lines()
        .enumerate()
        .map(|(i, l)| (i + 1, l.trim()))
        .filter(|(_, l)| !l.is_empty())
        .collect();

    let Some(&(_, first_line)) = non_empty_lines.first() else {
        return ExternalLootParseResult {
            events: Vec::new(),
            detected_format: "empty".to_string(),
            warnings: Vec::new(),
        };
    };

    let sample: Vec<&str> = non_empty_lines.iter().take(5).map(|(_, l)| *l).collect();
    let delim = detect_delimiter(&sample);
    let first_cols = split_delimited_fields(first_line, delim);
    let (header_map, start_idx) = match detect_external_header(&first_cols) {
        Some(map) => (Some(map), 1usize),
        None => (None, 0usize),
    };

    let detected_format = match header_map {
        Some(ref m) if m.is_ao_loot_logger => "ao_loot_logger".to_string(),
        Some(_) => "generic_csv".to_string(),
        None => "positional_csv".to_string(),
    };

    let mut events = Vec::new();
    let mut warnings = Vec::new();
    let caller_label = if caller_source.trim().is_empty() {
        "Caller-1".to_string()
    } else {
        caller_source.trim().to_string()
    };

    for &(line_no, line) in non_empty_lines.iter().skip(start_idx) {
        let cols = split_delimited_fields(line, delim);

        let (
            timestamp,
            player,
            player_guild,
            player_alliance,
            item_id,
            item_name,
            explicit_enchant,
            qty_str,
            looted_from,
            val_str,
        ) = if let Some(ref map) = header_map {
            let get = |idx: Option<usize>| -> String {
                idx.and_then(|i| cols.get(i))
                    .cloned()
                    .unwrap_or_default()
            };
            let opt = |idx: Option<usize>| -> Option<String> {
                let v = get(idx);
                if v.is_empty() {
                    None
                } else {
                    Some(v)
                }
            };
            (
                get(map.timestamp),
                get(map.player),
                opt(map.player_guild),
                opt(map.player_alliance),
                opt(map.item_id),
                get(map.item_name),
                map.enchantment
                    .and_then(|i| cols.get(i))
                    .filter(|v| !v.trim().is_empty())
                    .map(|v| parse_u8_clamped(v, 0)),
                get(map.quantity),
                opt(map.looted_from),
                get(map.estimated_value),
            )
        } else if let [ts, alliance, guild, player, id, item, qty, _, _, from, rest @ ..] = cols.as_slice() {
            // Headerless AO Loot Logger layout
            (
                ts.clone(),
                player.clone(),
                (!guild.is_empty()).then(|| guild.clone()),
                (!alliance.is_empty()).then(|| alliance.clone()),
                (!id.is_empty()).then(|| id.clone()),
                item.clone(),
                None,
                qty.clone(),
                (!from.is_empty()).then(|| from.clone()),
                rest.first().cloned().unwrap_or_default(),
            )
        } else if let [ts, player, item, qty, rest @ ..] = cols.as_slice() {
            (
                ts.clone(), player.clone(), None, None,
                rest.first().filter(|s| !s.is_empty()).cloned(),
                item.clone(), None, qty.clone(), None,
                rest.get(1).cloned().unwrap_or_default(),
            )
        } else {
            warnings.push(format!(
                "Línea {line_no}: columnas insuficientes en log externo ({})",
                cols.len()
            ));
            continue;
        };

        let effective_name = if item_name.is_empty() {
            item_id.clone().unwrap_or_default()
        } else {
            item_name
        };

        if player.is_empty() || effective_name.is_empty() {
            warnings.push(format!(
                "Línea {line_no}: falta jugador u objeto en log externo"
            ));
            continue;
        }

        let quantity = if qty_str.is_empty() {
            1
        } else {
            match parse_signed_i64(&qty_str) {
                Some(q) if q > 0 => q,
                _ => {
                    warnings.push(format!(
                        "Línea {line_no}: cantidad inválida '{qty_str}'"
                    ));
                    continue;
                }
            }
        };

        let enchantment = explicit_enchant
            .or_else(|| item_id.as_deref().map(extract_enchantment_from_item_id))
            .unwrap_or(0)
            .min(4);
        let estimated_value = parse_signed_i64(&val_str).unwrap_or(0).max(0);
        let epoch_secs = parse_timestamp_epoch(&timestamp);

        events.push(ExternalLootEvent {
            timestamp,
            epoch_secs,
            player: player.trim().to_string(),
            player_guild,
            player_alliance,
            item_id,
            item_name: effective_name.trim().to_string(),
            enchantment,
            quality: header_map.as_ref().and_then(|map| map.quality)
                .and_then(|col| cols.get(col))
                .map_or(0, |value| parse_u8_clamped(value, 0).min(5)),
            quantity,
            looted_from,
            estimated_value,
            caller_source: caller_label.clone(),
        });
    }

    ExternalLootParseResult {
        events,
        detected_format,
        warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_ten_thousand_malformed_lines_preserve_the_valid_tail() {
        assert!(parse_chest_log("").entries.is_empty());
        assert!(build_detected_window(0, &[]).is_none());
        let mut raw = "Date\tPlayer\tItem\tEnchantment\tQuality\tAmount\n".to_owned();
        raw.push_str(&"無効\tÁlvaro\tCañón\t0\t0\t9999999999999999999999\n".repeat(10_000));
        raw.push_str("2026-12-28 05:46:05\tÁlvaro\tCañón\t0\t0\t2\n");
        let log = parse_chest_log_filtered(&raw, &ChestTimeFilter::All);
        assert_eq!(log.warnings.len(), 10_000);
        assert_eq!(log.entries.len(), 1);
        assert_eq!(log.total_deposits, 2);
        assert_eq!(log.detected_windows.len(), 1);
        for anchor in [i64::MIN, i64::MAX] {
            assert_eq!(recommend_window_for_session(&log.detected_windows, Some(anchor)),
                log.recommended_window_id);
        }
    }

    #[test]
    fn extreme_amounts_and_clock_rollovers_do_not_wrap() {
        let raw: String = [i64::MIN, -1, 0, i64::MAX, 1].iter()
            .map(|amount| format!("2026-12-28 05:46:00\tÉcho\t物\t0\t0\t{amount}\n"))
            .collect();
        let parsed = parse_chest_log_filtered(&raw, &ChestTimeFilter::LastHours { hours: u32::MAX });
        assert_eq!(parsed.entries.len(), 4);
        assert_eq!(parsed.total_withdrawals, i64::MAX);
        assert_eq!(parsed.total_deposits, i64::MAX);
        let filter = ChestTimeFilter::RangeUtc { start: None, end: Some("23:59".into()) };
        assert!(resolve_chest_window_start(&filter, Some(NaiveDateTime::MAX)).is_ok());
    }

    #[test]
    fn parses_english_albion_chest_log_with_deposits_and_withdrawals() {
        let input = "\
Date\tPlayer\tItem\tEnchantment\tQuality\tAmount
\"2026-03-14 20:15:02\"\t\"Kaelen\"\t\"Elder's Carving Sword\"\t\"2\"\t\"3\"\t\"1\"
\"2026-03-14 20:16:10\"\t\"Mira\"\t\"Grandmaster's Bag\"\t\"1\"\t\"2\"\t\"3\"
\"2026-03-14 20:17:00\"\t\"Mira\"\t\"Grandmaster's Bag\"\t\"1\"\t\"2\"\t\"-1\"
";
        let res = parse_chest_log(input);
        assert_eq!(res.detected_language, Some(Language::En));
        assert!(res.warnings.is_empty());
        assert_eq!(res.entries.len(), 3);
        assert_eq!(res.total_deposits, 4);
        assert_eq!(res.total_withdrawals, 1);

        assert_eq!(res.entries[0].player, "Kaelen");
        assert_eq!(res.entries[0].item_name, "Elder's Carving Sword");
        assert_eq!(res.entries[0].enchantment, 2);
        assert_eq!(res.entries[0].quality, 3);
        assert_eq!(res.entries[0].kind, ChestMovementKind::Deposit);

        assert_eq!(res.entries[2].amount, -1);
        assert_eq!(res.entries[2].kind, ChestMovementKind::Withdrawal);
    }

    #[test]
    fn parses_spanish_albion_chest_log_with_accents_and_action_column() {
        let input = "\u{feff}\
Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad\tAcción
14/03/2026 21:05:11\tMateo\tEspada tallada del anciano\t3\tExcelente\t2\tDepositó
14/03/2026 21:08:40\tMateo\tEspada tallada del anciano\t3\tExcelente\t1\tRetiró
";
        let res = parse_chest_log(input);
        assert_eq!(res.detected_language, Some(Language::Es));
        assert!(res.warnings.is_empty());
        assert_eq!(res.entries.len(), 2);
        assert_eq!(res.entries[0].quality, 4);
        assert_eq!(res.entries[0].amount, 2);
        assert_eq!(res.entries[1].amount, -1);
        assert_eq!(res.entries[1].kind, ChestMovementKind::Withdrawal);
    }

    #[test]
    fn parses_headerless_chest_log_and_reports_bad_lines() {
        let input = "\
2026-03-14 20:10:00\tValeria\tElder's Shadowcaller\t1\t2\t1
bad_line_without_columns
2026-03-14 20:11:00\tValeria\tTome of Insight\t0\t1\tinvalid_qty
";
        let res = parse_chest_log(input);
        assert_eq!(res.entries.len(), 1);
        assert_eq!(res.warnings.len(), 2);
        assert_eq!(res.entries[0].item_name, "Elder's Shadowcaller");
    }

    #[test]
    fn parses_ao_loot_logger_semicolon_csv() {
        let input = "\
timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name
2026-03-14T20:15:00Z;ALLY;WhiteLedger;Kaelen;T8_2H_CLEAVER_HELL@2;Elder's Carving Sword;1;;;WorldBossChest
2026-03-14T20:15:10Z;ALLY;WhiteLedger;Mira;T7_BAG@1;Grandmaster's Bag;2;;;EnemyPlayer
";
        let res = parse_external_loot_log(input, "Caller-Alpha");
        assert_eq!(res.detected_format, "ao_loot_logger");
        assert!(res.warnings.is_empty());
        assert_eq!(res.events.len(), 2);
        assert_eq!(res.events[0].enchantment, 2);
        assert_eq!(res.events[0].caller_source, "Caller-Alpha");
        assert!(res.events[0].epoch_secs.is_some());
        assert_eq!(res.events[1].quantity, 2);
        assert_eq!(res.events[1].looted_from.as_deref(), Some("EnemyPlayer"));
    }

    /// Chest log spanning yesterday evening and today's session (UTC).
    const MULTI_DAY_LOG: &str = "\
Date\tPlayer\tItem\tEnchantment\tQuality\tAmount
2026-03-13 21:30:00\tOldTimer\tGrandmaster's Bag\t0\t1\t5
2026-03-13 23:55:00\tOldTimer\tGrandmaster's Bag\t0\t1\t-2
2026-03-14 17:10:00\tEarlyBird\tElder's Carving Sword\t1\t2\t1
2026-03-14 19:05:00\tKaelen\tElder's Carving Sword\t2\t3\t1
2026-03-14 20:15:00\tMira\tGrandmaster's Bag\t1\t2\t3
2026-03-14 20:47:00\tMira\tGrandmaster's Bag\t1\t2\t-1
";

    #[test]
    fn chest_filter_all_keeps_every_movement_and_reports_latest() {
        let res = parse_chest_log_filtered(MULTI_DAY_LOG, &ChestTimeFilter::All);
        assert_eq!(res.entries.len(), 6);
        assert_eq!(res.total_deposits, 10);
        assert_eq!(res.total_withdrawals, 3);
        let summary = res.time_filter.expect("summary present");
        assert_eq!(summary.total_entries, 6);
        assert_eq!(summary.kept_entries, 6);
        assert_eq!(summary.discarded_entries, 0);
        assert_eq!(summary.window_start_utc, None);
        assert_eq!(summary.latest_entry_utc.as_deref(), Some("2026-03-14 20:47"));
    }

    #[test]
    fn chest_filter_last_hours_is_anchored_to_newest_movement() {
        let res = parse_chest_log_filtered(MULTI_DAY_LOG, &ChestTimeFilter::LastHours { hours: 2 });
        // Window 18:47 → 20:47 UTC keeps Kaelen + both Mira rows.
        assert_eq!(res.entries.len(), 3);
        assert!(res.entries.iter().all(|e| e.player != "OldTimer" && e.player != "EarlyBird"));
        assert_eq!(res.total_deposits, 4);
        assert_eq!(res.total_withdrawals, 1);
        let summary = res.time_filter.expect("summary present");
        assert_eq!(summary.discarded_entries, 3);
        assert_eq!(summary.window_start_utc.as_deref(), Some("2026-03-14 18:47"));

        let wide = parse_chest_log_filtered(MULTI_DAY_LOG, &ChestTimeFilter::LastHours { hours: 8 });
        // 12:47 → 20:47 drops only yesterday's movements.
        assert_eq!(wide.entries.len(), 4);
        assert_eq!(wide.time_filter.unwrap().discarded_entries, 2);
    }

    #[test]
    fn chest_filter_window_start_is_inclusive() {
        let res = parse_chest_log_filtered(MULTI_DAY_LOG, &ChestTimeFilter::SinceUtc {
            time: "19:05".to_string(),
        });
        assert_eq!(res.entries.len(), 3);
        assert_eq!(res.entries[0].player, "Kaelen");
    }

    #[test]
    fn chest_filter_since_hhmm_rolls_back_to_previous_day_when_needed() {
        // 23:00 is later than the newest movement (20:47) → resolves to 2026-03-13 23:00.
        let res = parse_chest_log_filtered(MULTI_DAY_LOG, &ChestTimeFilter::SinceUtc {
            time: "23:00".to_string(),
        });
        let summary = res.time_filter.clone().unwrap();
        assert_eq!(summary.window_start_utc.as_deref(), Some("2026-03-13 23:00"));
        assert_eq!(res.entries.len(), 5);
        assert_eq!(res.entries[0].amount, -2);
    }

    #[test]
    fn chest_hhmm_uses_latest_utc_movement_across_month_year_and_zones() {
        for (prev, next) in [("2026-12-31", "2027-01-01"), ("2024-02-29", "2024-03-01")] {
            let raw = format!("Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad\n\
                {next}T01:03:00+01:00\tHoy\tBolsa\t0\t1\t3\n\
                {prev} 23:59:00\tAnoche\tBolsa\t0\t1\t1\n\
                {prev} 23:58:59\tAntes\tBolsa\t0\t1\t2");
            let res = parse_chest_log_filtered(&raw, &ChestTimeFilter::SinceUtc {
                time: "23:59".into(),
            });
            assert_eq!(res.time_filter.unwrap().window_start_utc, Some(format!("{prev} 23:59")));
            assert_eq!(res.entries.len(), 2);
            assert!(res.entries.iter().all(|v| v.player != "Antes"));
            let res = parse_chest_log_filtered(&raw, &ChestTimeFilter::SinceUtc {
                time: "00:00".into(),
            });
            assert_eq!(res.entries.len(), 1);
            assert_eq!(res.entries[0].player, "Hoy");
        }
        assert_eq!(
            parse_timestamp_epoch("2026-12-31T19:00:00-05:00"),
            parse_timestamp_epoch("2027-01-01 00:00:00")
        );
    }

    #[test]
    fn chest_filter_since_full_datetime_and_spanish_dates() {
        let es_log = "\
Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad
13/03/2026 22:00:00\tAyer\tBolsa\t0\t1\t1
14/03/2026 20:00:00\tHoy\tBolsa\t0\t1\t2
";
        let res = parse_chest_log_filtered(es_log, &ChestTimeFilter::SinceUtc {
            time: "2026-03-14 00:00".to_string(),
        });
        assert_eq!(res.entries.len(), 1);
        assert_eq!(res.entries[0].player, "Hoy");
        assert_eq!(res.total_deposits, 2);
    }

    #[test]
    fn chest_filter_parses_english_12h_client_timestamps() {
        let en_log = "\
Date\tPlayer\tItem\tEnchantment\tQuality\tAmount
3/13/2026 11:40:00 PM\tLate\tBag\t0\t1\t1
3/14/2026 8:15:02 PM\tNow\tBag\t0\t1\t1
";
        let res = parse_chest_log_filtered(en_log, &ChestTimeFilter::LastHours { hours: 4 });
        assert_eq!(res.entries.len(), 1);
        assert_eq!(res.entries[0].player, "Now");
        assert_eq!(
            res.time_filter.unwrap().latest_entry_utc.as_deref(),
            Some("2026-03-14 20:15")
        );
    }

    #[test]
    fn chest_filter_keeps_undated_rows_and_warns_on_invalid_time() {
        let log = "\
2026-03-14 20:00:00\tA\tBag\t0\t1\t1
sin-fecha\tB\tBag\t0\t1\t1
2026-03-13 08:00:00\tC\tBag\t0\t1\t1
";
        let res = parse_chest_log_filtered(log, &ChestTimeFilter::LastHours { hours: 2 });
        let players: Vec<&str> = res.entries.iter().map(|e| e.player.as_str()).collect();
        assert_eq!(players, vec!["A", "B"]);
        assert_eq!(res.time_filter.as_ref().unwrap().undated_entries, 1);

        let invalid = parse_chest_log_filtered(log, &ChestTimeFilter::SinceUtc {
            time: "25:99".to_string(),
        });
        assert_eq!(invalid.entries.len(), 3);
        assert!(invalid.warnings.iter().any(|w| w.contains("25:99")));
        assert_eq!(invalid.time_filter.unwrap().window_start_utc, None);
    }

    #[test]
    fn chest_filter_resolution_handles_missing_anchor_and_zero_hours() {
        assert_eq!(
            resolve_chest_window_start(&ChestTimeFilter::LastHours { hours: 4 }, None),
            Ok(None)
        );
        let anchor = NaiveDateTime::parse_from_str("2026-03-14 20:00:00", "%Y-%m-%d %H:%M:%S")
            .unwrap();
        assert_eq!(
            resolve_chest_window_start(&ChestTimeFilter::LastHours { hours: 0 }, Some(anchor)),
            Ok(None)
        );
        assert_eq!(
            resolve_chest_window_start(
                &ChestTimeFilter::SinceUtc { time: "20:00".to_string() },
                Some(anchor)
            ),
            Ok(Some(anchor))
        );
    }

    #[test]
    fn chest_time_filter_deserializes_from_frontend_payloads() {
        let last: ChestTimeFilter = serde_json::from_str(r#"{"mode":"last_hours","hours":4}"#).unwrap();
        assert_eq!(last, ChestTimeFilter::LastHours { hours: 4 });
        let since: ChestTimeFilter =
            serde_json::from_str(r#"{"mode":"since_utc","time":"18:30"}"#).unwrap();
        assert_eq!(since, ChestTimeFilter::SinceUtc { time: "18:30".to_string() });
        let all: ChestTimeFilter = serde_json::from_str(r#"{"mode":"all"}"#).unwrap();
        assert_eq!(all, ChestTimeFilter::All);
    }

    #[test]
    fn parses_guild_members_from_roster_and_plain_list() {
        let roster = "Jugador\tRango\nKaelen\tOfficer\nMira\tMember\nkaelen\tOfficer\n";
        let parsed = parse_guild_members(roster);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "Kaelen");
        assert_eq!(parsed[0].rank.as_deref(), Some("Officer"));

        let csv_line = "Alpha, Beta, Gamma, alpha";
        let parsed_csv = parse_guild_members(csv_line);
        assert_eq!(parsed_csv.len(), 3);
    }

    #[test]
    fn real_spanish_albion_multi_window_log_separates_deposits_clearing_sweep_and_stray_next_day() {
        // Real Spanish Albion Online guild chest clipboard layout:
        // quoted tab-separated headers, MM/DD/YYYY HH:MM:SS timestamps, Spanish accented names.
        let raw = "\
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
        let full = parse_chest_log(raw);
        assert_eq!(full.detected_language, Some(Language::Es));
        assert!(full.warnings.is_empty(), "unexpected warnings: {:?}", full.warnings);
        assert_eq!(full.entries.len(), 12);
        assert_eq!(full.detected_windows.len(), 3);

        // Cluster A: 7-player deposit burst on 12/28 05:46:23..05:47:26
        let cluster_a = &full.detected_windows[0];
        assert_eq!(cluster_a.kind, ChestWindowKind::DepositBurst);
        assert_eq!(cluster_a.start_utc, "2026-12-28 05:46:23");
        assert_eq!(cluster_a.end_utc, "2026-12-28 05:47:26");
        assert_eq!(cluster_a.depositor_count, 7);
        assert_eq!(cluster_a.total_deposits, 18);
        assert_eq!(cluster_a.total_withdrawals, 0);

        // Cluster B: Ex0n1xz bulk chest-clearing sweep (-47) on 12/28 05:56:09..05:57:29
        let cluster_b = &full.detected_windows[1];
        assert_eq!(cluster_b.kind, ChestWindowKind::ClearingSweep);
        assert_eq!(cluster_b.start_utc, "2026-12-28 05:56:09");
        assert_eq!(cluster_b.end_utc, "2026-12-28 05:57:29");
        assert_eq!(cluster_b.total_withdrawals, 47);
        assert_eq!(cluster_b.primary_player.as_deref(), Some("Ex0n1xz"));

        // Cluster C: Stray next-day deposit by B1gBrian on 12/29 05:47:03
        let cluster_c = &full.detected_windows[2];
        assert_eq!(cluster_c.kind, ChestWindowKind::DepositBurst);
        assert_eq!(cluster_c.start_utc, "2026-12-29 05:47:03");
        assert_eq!(cluster_c.depositor_count, 1);

        // Auto-selection MUST choose Cluster A (main 7-player deposit burst),
        // excluding Cluster B (-47 sweep) and Cluster C (stray next-day deposit).
        assert_eq!(full.recommended_window_id.as_deref(), Some(cluster_a.id.as_str()));

        let filtered = parse_chest_log_filtered(
            raw,
            &ChestTimeFilter::RangeUtc {
                start: Some(cluster_a.start_utc.clone()),
                end: Some(cluster_a.end_utc.clone()),
            },
        );
        assert_eq!(filtered.entries.len(), 7);
        assert_eq!(filtered.total_deposits, 18);
        assert_eq!(filtered.total_withdrawals, 0);
        assert!(filtered.entries.iter().any(|e| e.player == "Ex0n1xz" && e.amount == 3));
        assert!(filtered.entries.iter().all(|e| e.player != "B1gBrian"));
        let tf = filtered.time_filter.expect("time filter summary");
        assert_eq!(tf.discarded_entries, 5);
        assert_eq!(tf.window_start_utc.as_deref(), Some("2026-12-28 05:46"));
        assert_eq!(tf.window_end_utc.as_deref(), Some("2026-12-28 05:47"));
        // All 3 windows remain available in detected_windows so caller can switch in 1 click.
        assert_eq!(filtered.detected_windows.len(), 3);
    }

    #[test]
    fn consistent_slash_date_order_and_midnight_utc_rollover_clustering() {
        // Mix unambiguous MM/DD ("12/28/2026") with ambiguous ("12/04/2026"):
        // must lock entire log to MM/DD/YYYY (Dec 4, not Apr 12).
        let mixed_slash = "\
\"Fecha\"\t\"Jugador\"\t\"Objeto\"\t\"Encantamiento\"\t\"Calidad\"\t\"Cantidad\"
\"12/28/2026 23:56:10\"\t\"Alpha\"\t\"Bolsa\"\t\"0\"\t\"1\"\t\"2\"
\"12/29/2026 00:03:45\"\t\"Beta\"\t\"Capa\"\t\"1\"\t\"2\"\t\"1\"
\"12/04/2026 18:10:00\"\t\"OldOne\"\t\"Casco\"\t\"0\"\t\"1\"\t\"1\"
";
        let res = parse_chest_log(mixed_slash);
        assert_eq!(res.detected_windows.len(), 2);
        // First window is Dec 4 (2026-12-04), NOT Apr 12 (2026-04-12)!
        assert_eq!(res.detected_windows[0].start_utc, "2026-12-04 18:10:00");
        // Second window spans midnight UTC cleanly in one burst (23:56:10 .. 00:03:45).
        assert_eq!(res.detected_windows[1].start_utc, "2026-12-28 23:56:10");
        assert_eq!(res.detected_windows[1].end_utc, "2026-12-29 00:03:45");
        assert_eq!(res.detected_windows[1].depositor_count, 2);
        assert_eq!(
            res.recommended_window_id.as_deref(),
            Some(res.detected_windows[1].id.as_str())
        );

        // HH:MM RangeUtc across midnight UTC ("23:55" to "00:05") keeps both sides of midnight.
        let midnight_range = parse_chest_log_filtered(
            mixed_slash,
            &ChestTimeFilter::RangeUtc {
                start: Some("23:55".into()),
                end: Some("00:05".into()),
            },
        );
        assert_eq!(midnight_range.entries.len(), 2);
        assert!(midnight_range.entries.iter().all(|e| e.player != "OldOne"));

        // Session anchor near Dec 4 selects Dec 4 burst even though Dec 28 is newer.
        let dec4_epoch = parse_timestamp_epoch("2026-12-04 18:00:00");
        assert_eq!(
            recommend_window_for_session(&res.detected_windows, dec4_epoch).as_deref(),
            Some(res.detected_windows[0].id.as_str())
        );
    }

    #[test]
    fn overlapping_chest_pages_count_only_exact_movements_once() {
        let header = "Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad";
        let row = "2026-12-30 20:10:00\tMara\tHuargo\t0\t1\t2";
        let next = row.replace("10:00", "10:01");
        let withdrawal = row.replace("\t2", "\t-2");
        let log = parse_chest_log(&format!("{header}\n{row}\r\n{header}\n{row}\n{next}\n{header}\n{next}\n{withdrawal}"));
        assert!(log.warnings.is_empty());
        assert_eq!(log.entries.len(), 3);
        assert_eq!((log.total_deposits, log.total_withdrawals), (4, 2));
    }
}
