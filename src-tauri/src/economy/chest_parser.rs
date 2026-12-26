use std::collections::HashSet;

use chrono::{DateTime, Duration, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};

use crate::core::i18n::Language;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChestMovementKind {
    Deposit,
    Withdrawal,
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
}

/// UTC date/time window applied to a pasted Chest Log so stale movements
/// (e.g. yesterday's deposits) are discarded automatically.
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
    if let Some((_, suffix)) = item_id.rsplit_once('@') {
        if let Ok(level) = suffix.trim().parse::<u8>() {
            return level.min(4);
        }
    }
    0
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

/// Parses the timestamp layouts produced by the Albion client (ES/EN, 24h and
/// 12h AM/PM) and common CSV exports. Values are interpreted as UTC.
fn parse_naive_utc(cleaned: &str) -> Option<NaiveDateTime> {
    const FORMATS: [&str; 19] = [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
        "%m/%d/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%m/%d/%Y %H:%M",
        "%m/%d/%Y %I:%M:%S %p",
        "%d/%m/%Y %I:%M:%S %p",
        "%m/%d/%Y %I:%M %p",
        "%d.%m.%Y %H:%M:%S",
        "%d.%m.%Y %H:%M",
        "%d-%m-%Y %H:%M:%S",
        "%Y.%m.%d %H:%M:%S",
        "%Y.%m.%d %H:%M",
    ];
    if let Ok(dt) = DateTime::parse_from_rfc3339(cleaned) {
        return Some(dt.naive_utc());
    }
    FORMATS
        .iter()
        .find_map(|fmt| NaiveDateTime::parse_from_str(cleaned, fmt).ok())
}

fn format_utc_minute(ndt: NaiveDateTime) -> String {
    ndt.format("%Y-%m-%d %H:%M").to_string()
}

/// Resolves the inclusive UTC start of the filter window, anchored to the newest
/// dated movement. Returns `Ok(None)` when no window applies.
pub fn resolve_chest_window_start(
    filter: &ChestTimeFilter,
    latest: Option<NaiveDateTime>,
) -> Result<Option<NaiveDateTime>, String> {
    match filter {
        ChestTimeFilter::All => Ok(None),
        ChestTimeFilter::LastHours { hours } => {
            if *hours == 0 {
                return Ok(None);
            }
            Ok(latest.map(|anchor| anchor - Duration::hours(i64::from(*hours))))
        }
        ChestTimeFilter::SinceUtc { time } => {
            let raw = time.trim();
            if raw.is_empty() {
                return Ok(None);
            }
            if let Some(full) = parse_naive_utc(raw) {
                return Ok(Some(full));
            }
            let clock = ["%H:%M", "%H:%M:%S", "%H.%M", "%Hh%M"]
                .iter()
                .find_map(|fmt| NaiveTime::parse_from_str(raw, fmt).ok())
                .ok_or_else(|| format!("Hora UTC inválida '{raw}' (usa HH:MM)"))?;
            let Some(anchor) = latest else {
                return Ok(None);
            };
            let same_day = anchor.date().and_time(clock);
            let start = if same_day > anchor {
                same_day - Duration::days(1)
            } else {
                same_day
            };
            Ok(Some(start))
        }
    }
}

/// Applies a UTC time window to a parsed Chest Log, discarding movements older
/// than the window start and recomputing deposit/withdrawal totals.
/// Movements with an unparseable timestamp are kept and counted separately.
pub fn apply_chest_time_filter(
    mut result: ChestParseResult,
    filter: &ChestTimeFilter,
) -> ChestParseResult {
    let stamped: Vec<(ChestLogEntry, Option<NaiveDateTime>)> = std::mem::take(&mut result.entries)
        .into_iter()
        .map(|entry| {
            let ts = parse_naive_utc(entry.timestamp.trim().trim_matches('"'));
            (entry, ts)
        })
        .collect();

    let total_entries = stamped.len();
    let undated_entries = stamped.iter().filter(|(_, ts)| ts.is_none()).count();
    let latest = stamped.iter().filter_map(|(_, ts)| *ts).max();

    let window_start = match resolve_chest_window_start(filter, latest) {
        Ok(start) => start,
        Err(msg) => {
            result.warnings.push(msg);
            None
        }
    };

    let kept: Vec<ChestLogEntry> = stamped
        .into_iter()
        .filter(|(_, ts)| match (window_start, ts) {
            (Some(start), Some(ts)) => *ts >= start,
            _ => true,
        })
        .map(|(entry, _)| entry)
        .collect();

    result.total_deposits = kept
        .iter()
        .filter(|e| e.amount > 0)
        .map(|e| e.amount)
        .sum();
    result.total_withdrawals = kept
        .iter()
        .filter(|e| e.amount < 0)
        .map(|e| e.amount.abs())
        .sum();
    result.time_filter = Some(ChestTimeFilterSummary {
        total_entries,
        kept_entries: kept.len(),
        discarded_entries: total_entries - kept.len(),
        undated_entries,
        window_start_utc: window_start.map(format_utc_minute),
        latest_entry_utc: latest.map(format_utc_minute),
    });
    result.entries = kept;
    result
}

/// Parses a Chest Log and applies the optional UTC time window in one step.
pub fn parse_chest_log_filtered(raw: &str, filter: &ChestTimeFilter) -> ChestParseResult {
    apply_chest_time_filter(parse_chest_log(raw), filter)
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
                score += count;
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
        "excellent" | "excelente" => 4,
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
    let cleaned_input = raw.trim_start_matches('\u{feff}');
    let non_empty_lines: Vec<(usize, &str)> = cleaned_input
        .lines()
        .enumerate()
        .map(|(i, line)| (i + 1, line.trim()))
        .filter(|(_, line)| !line.is_empty())
        .collect();

    if non_empty_lines.is_empty() {
        return ChestParseResult {
            entries: Vec::new(),
            detected_language: None,
            total_deposits: 0,
            total_withdrawals: 0,
            warnings: Vec::new(),
            time_filter: None,
        };
    }

    let sample: Vec<&str> = non_empty_lines.iter().map(|(_, l)| *l).collect();
    let delim = detect_delimiter(&sample);

    let first_cols = split_delimited_fields(non_empty_lines[0].1, delim);
    let (header_map, start_idx) = match detect_chest_header(&first_cols) {
        Some(map) => (Some(map), 1usize),
        None => (None, 0usize),
    };

    let detected_language = header_map.as_ref().and_then(|h| h.language);
    let mut entries = Vec::new();
    let mut warnings = Vec::new();
    let mut total_deposits = 0i64;
    let mut total_withdrawals = 0i64;

    for &(line_no, line) in &non_empty_lines[start_idx..] {
        let cols = split_delimited_fields(line, delim);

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
                let qual = parse_u8_clamped(&get(map.quality), 1);
                let amt = get(map.amount);
                let action = map.action.and_then(|i| cols.get(i)).cloned();
                (ts, player, item, ench, qual, amt, action)
            } else if cols.len() >= 6 {
                (
                    cols[0].clone(),
                    cols[1].clone(),
                    cols[2].clone(),
                    parse_u8_clamped(&cols[3], 0),
                    parse_u8_clamped(&cols[4], 1),
                    cols[5].clone(),
                    cols.get(6).cloned(),
                )
            } else if cols.len() >= 4 {
                (
                    cols[0].clone(),
                    cols[1].clone(),
                    cols[2].clone(),
                    0,
                    1,
                    cols[3].clone(),
                    None,
                )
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
                amount = -amount;
            }
        }

        if amount == 0 {
            continue;
        }

        let kind = if amount > 0 {
            total_deposits += amount;
            ChestMovementKind::Deposit
        } else {
            total_withdrawals += amount.abs();
            ChestMovementKind::Withdrawal
        };

        entries.push(ChestLogEntry {
            timestamp,
            player: player.trim().to_string(),
            item_name: item_name.trim().to_string(),
            enchantment: enchantment.min(4),
            quality: quality.clamp(1, 5),
            amount,
            kind,
            raw_line: line_no,
        });
    }

    ChestParseResult {
        entries,
        detected_language,
        total_deposits,
        total_withdrawals,
        warnings,
        time_filter: None,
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

    if non_empty_lines.is_empty() {
        return ExternalLootParseResult {
            events: Vec::new(),
            detected_format: "empty".to_string(),
            warnings: Vec::new(),
        };
    }

    let sample: Vec<&str> = non_empty_lines.iter().map(|(_, l)| *l).collect();
    let delim = detect_delimiter(&sample);
    let first_cols = split_delimited_fields(non_empty_lines[0].1, delim);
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

    for &(line_no, line) in &non_empty_lines[start_idx..] {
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
                    .map(|v| parse_u8_clamped(v, 0)),
                get(map.quantity),
                opt(map.looted_from),
                get(map.estimated_value),
            )
        } else if cols.len() >= 10 {
            // Headerless AO Loot Logger layout
            (
                cols[0].clone(),
                cols[3].clone(),
                (!cols[2].is_empty()).then(|| cols[2].clone()),
                (!cols[1].is_empty()).then(|| cols[1].clone()),
                (!cols[4].is_empty()).then(|| cols[4].clone()),
                cols[5].clone(),
                None,
                cols[6].clone(),
                (!cols[9].is_empty()).then(|| cols[9].clone()),
                cols.get(10).cloned().unwrap_or_default(),
            )
        } else if cols.len() >= 4 {
            // Positional generic CSV: timestamp, player, item_name, quantity[, item_id[, estimated_value]]
            (
                cols[0].clone(),
                cols[1].clone(),
                None,
                None,
                cols.get(4).filter(|s| !s.is_empty()).cloned(),
                cols[2].clone(),
                None,
                cols[3].clone(),
                None,
                cols.get(5).cloned().unwrap_or_default(),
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
}
