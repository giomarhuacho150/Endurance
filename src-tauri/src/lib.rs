pub mod api;
pub mod core;
pub mod economy;
pub mod storage;

use std::sync::Arc;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};
use uuid::Uuid;

use crate::api::aodp::{
    AodpClient, MarketHistoryRequest, MarketHistoryResponse, MarketPriceRequest,
    MarketQueryResponse,
};
use crate::api::catalog::{CatalogItem, CatalogStatus, ItemCatalog};
use crate::api::killboard::{
    enrich_snapshot_gear_values, GuildSearchHit, KillboardClient, PlayerProfileSnapshot,
    PlayerSearchHit, RegearFetchResponse, RegearFilterCriteria,
};
use crate::core::config::{AlbionServer, AppConfig};
use crate::core::guild_profile::{ActivityPreset, GuildProfile};
use crate::core::i18n::Language;
use crate::economy::audit_engine::{run_audit, AuditInput, AuditReport};
use crate::economy::chest_parser::{
    parse_chest_log, parse_chest_log_filtered, parse_external_loot_log, parse_guild_members,
    ChestParseResult, ChestTimeFilter, ExternalLootParseResult, GuildMemberEntry,
};
use crate::economy::discord_fmt::{
    export_audit_csv, export_audit_json, export_split_csv, export_split_json,
    format_audit_discord, format_split_discord,
};
use crate::economy::split_engine::{calculate_split, SplitInput, SplitResult, ValuationMode};
use crate::storage::db::{
    AuditItemDbRow, AuditSessionRecord, CacheStats, Database, PingSplitRecord, RegearReviewRecord,
    SplitDbRecord,
};

pub struct AppState {
    pub db: Database,
    pub aodp: AodpClient,
    pub catalog: Arc<ItemCatalog>,
    pub killboard: KillboardClient,
}

const PLAYER_PROFILE_CACHE_KEY: &str = "player_profile_snapshot";

#[derive(Debug, Serialize)]
pub struct BootstrapPayload {
    pub config: AppConfig,
    pub active_profile: GuildProfile,
    pub profiles: Vec<GuildProfile>,
    pub default_presets: Vec<ActivityPreset>,
    pub player_snapshot: Option<PlayerProfileSnapshot>,
}

#[derive(Debug, Serialize)]
pub struct SplitComputationResponse {
    pub result: SplitResult,
    pub discord_markdown: String,
    pub csv: String,
    pub json: String,
}

#[derive(Debug, Serialize)]
pub struct AuditExportResponse {
    pub discord_markdown: String,
    pub csv: String,
    pub json: String,
}

#[derive(Debug, Deserialize)]
pub struct SaveAuditSessionPayload {
    pub title: String,
    pub activity_type: String,
    pub raw_chest_logs: String,
    pub raw_loot_logs: String,
    pub report: AuditReport,
}

#[derive(Debug, Deserialize)]
pub struct MarketFetchPayload {
    pub server: AlbionServer,
    pub item_ids: Vec<String>,
    #[serde(default)]
    pub locations: Vec<String>,
    #[serde(default = "default_quality")]
    pub quality: u8,
    #[serde(default)]
    pub force_refresh: bool,
    #[serde(default)]
    pub cache_only: bool,
}

#[derive(Debug, Deserialize)]
pub struct MarketHistoryPayload {
    pub server: AlbionServer,
    pub item_id: String,
    #[serde(default)]
    pub locations: Vec<String>,
    #[serde(default = "default_quality")]
    pub quality: u8,
    #[serde(default = "default_history_days")]
    pub days: usize,
}

fn default_history_days() -> usize {
    7
}

fn default_quality() -> u8 {
    1
}

#[derive(Debug, Deserialize)]
pub struct FetchRegearsPayload {
    pub server: AlbionServer,
    pub guild_id: Option<String>,
    pub guild_name: Option<String>,
    pub start_utc: Option<String>,
    pub end_utc: Option<String>,
    pub assist_threshold: u32,
}

#[derive(Debug, Deserialize)]
pub struct ImportRegearsJsonPayload {
    pub server: AlbionServer,
    pub raw_json: String,
    pub guild_id: Option<String>,
    pub guild_name: Option<String>,
    pub start_utc: Option<String>,
    pub end_utc: Option<String>,
    pub assist_threshold: u32,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRegearStatusPayload {
    pub kill_event_id: i64,
    pub status: String,
    pub reviewer_notes: String,
    pub estimated_regear_silver: i64,
}

fn default_empty_json_array() -> String {
    "[]".to_string()
}

#[derive(Debug, Deserialize)]
pub struct SavePingSplitPayload {
    pub id: Option<String>,
    pub title: String,
    pub activity_type: String,
    pub utc_stamp: String,
    pub gross_silver: i64,
    pub bank_repair_silver: i64,
    pub net_chest_silver: i64,
    pub participants_count: i64,
    pub party_cap: Option<i64>,
    #[serde(default)]
    pub caller_pct: f64,
    #[serde(default)]
    pub caller_silver: i64,
    #[serde(default)]
    pub scout_count: i64,
    #[serde(default)]
    pub scouts_total_silver: i64,
    #[serde(default)]
    pub per_scout_silver: i64,
    pub distributable_silver: i64,
    pub per_person_silver: i64,
    #[serde(default = "default_empty_json_array")]
    pub missing_players_json: String,
    pub discord_markdown: String,
}

#[tauri::command]
fn bootstrap_app(state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let config = state.db.get_app_config().map_err(|e| e.to_string())?;
    let active_profile = state
        .db
        .get_active_guild_profile()
        .map_err(|e| e.to_string())?;
    let profiles = state.db.list_guild_profiles().map_err(|e| e.to_string())?;
    let player_snapshot = state
        .db
        .get_setting_raw(PLAYER_PROFILE_CACHE_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<PlayerProfileSnapshot>(&raw).ok());
    Ok(BootstrapPayload {
        config,
        active_profile,
        profiles,
        default_presets: ActivityPreset::all_defaults(),
        player_snapshot,
    })
}

#[tauri::command]
fn save_app_config(state: State<'_, AppState>, config: AppConfig) -> Result<AppConfig, String> {
    let clean = config.sanitized()?;
    state.db.save_app_config(&clean).map_err(|e| e.to_string())?;
    Ok(clean)
}

#[tauri::command]
fn save_guild_profile(
    state: State<'_, AppState>,
    mut profile: GuildProfile,
    set_active: bool,
) -> Result<GuildProfile, String> {
    profile.normalize();
    profile.validate().map_err(|e| e.to_string())?;
    state
        .db
        .upsert_guild_profile(&profile, set_active)
        .map_err(|e| e.to_string())?;
    if set_active {
        let mut cfg = state.db.get_app_config().map_err(|e| e.to_string())?;
        cfg.active_profile_id = Some(profile.id.clone());
        cfg.active_server = profile.server;
        cfg.language = profile.language;
        cfg.cta_min_assists = profile.regear.cta_min_assists;
        state.db.save_app_config(&cfg).map_err(|e| e.to_string())?;
    }
    Ok(profile)
}

#[tauri::command]
fn set_active_guild_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<GuildProfile, String> {
    state
        .db
        .set_active_guild_profile(&profile_id)
        .map_err(|e| e.to_string())?;
    let active = state
        .db
        .get_active_guild_profile()
        .map_err(|e| e.to_string())?;
    let mut cfg = state.db.get_app_config().map_err(|e| e.to_string())?;
    cfg.active_profile_id = Some(active.id.clone());
    cfg.active_server = active.server;
    cfg.language = active.language;
    state.db.save_app_config(&cfg).map_err(|e| e.to_string())?;
    Ok(active)
}

#[tauri::command]
fn export_guild_profile_json(profile: GuildProfile) -> Result<String, String> {
    profile.export_json().map_err(|e| e.to_string())
}

#[tauri::command]
fn import_guild_profile_json(
    state: State<'_, AppState>,
    raw_json: String,
    set_active: bool,
) -> Result<GuildProfile, String> {
    let profile = GuildProfile::import_json(&raw_json).map_err(|e| e.to_string())?;
    state
        .db
        .upsert_guild_profile(&profile, set_active)
        .map_err(|e| e.to_string())?;
    Ok(profile)
}

#[tauri::command]
fn cmd_parse_chest_log(raw: String, time_filter: Option<ChestTimeFilter>) -> ChestParseResult {
    match time_filter {
        Some(filter) => parse_chest_log_filtered(&raw, &filter),
        None => parse_chest_log(&raw),
    }
}

#[tauri::command]
fn cmd_parse_external_loot_log(raw: String, caller_source: String) -> ExternalLootParseResult {
    parse_external_loot_log(&raw, &caller_source)
}

#[tauri::command]
fn cmd_parse_guild_members(raw: String) -> Vec<GuildMemberEntry> {
    parse_guild_members(&raw)
}

#[tauri::command]
fn cmd_run_audit(input: AuditInput) -> AuditReport {
    run_audit(&input)
}

#[tauri::command]
fn cmd_export_audit(
    report: AuditReport,
    title: String,
    language: Language,
) -> Result<AuditExportResponse, String> {
    let discord_markdown = format_audit_discord(&report, &title, language);
    let csv = export_audit_csv(&report).map_err(|e| e.to_string())?;
    let json = export_audit_json(&report).map_err(|e| e.to_string())?;
    Ok(AuditExportResponse {
        discord_markdown,
        csv,
        json,
    })
}

#[tauri::command]
fn cmd_save_audit_session(
    state: State<'_, AppState>,
    payload: SaveAuditSessionPayload,
) -> Result<AuditSessionRecord, String> {
    let active_profile = state
        .db
        .get_active_guild_profile()
        .map_err(|e| e.to_string())?;
    let session_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let status = if payload.report.counts_by_status.missing > 0 {
        "has_missing".to_string()
    } else {
        "clean".to_string()
    };
    let summary_json = serde_json::to_string(&payload.report).map_err(|e| e.to_string())?;

    let session = AuditSessionRecord {
        id: session_id.clone(),
        guild_profile_id: Some(active_profile.id),
        title: if payload.title.trim().is_empty() {
            format!("Auditoría {}", &now[..10])
        } else {
            payload.title.trim().to_string()
        },
        activity_type: payload.activity_type,
        status,
        raw_chest_logs: payload.raw_chest_logs,
        raw_loot_logs: payload.raw_loot_logs,
        summary_json,
        created_at: now.clone(),
        updated_at: now,
    };

    let rows: Vec<AuditItemDbRow> = payload
        .report
        .items
        .iter()
        .map(|item| AuditItemDbRow {
            id: Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            player_name: item.player_name.clone(),
            item_name: item.item_name.clone(),
            item_id: item.item_id.clone(),
            enchantment: item.enchantment,
            quantity_looted: item.quantity_looted,
            quantity_deposited: item.quantity_deposited,
            quantity_lost: item.quantity_lost_on_death,
            quantity_resolved: item.quantity_resolved,
            quantity_missing: item.quantity_missing,
            estimated_unit_value: item.estimated_unit_value,
            status: item.status.as_str().to_string(),
            caller_source: if item.caller_sources.is_empty() {
                None
            } else {
                Some(item.caller_sources.join(", "))
            },
            notes: item.notes.clone(),
        })
        .collect();

    state
        .db
        .save_audit_session(&session, &rows)
        .map_err(|e| e.to_string())?;
    Ok(session)
}

#[tauri::command]
fn cmd_list_audit_sessions(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<AuditSessionRecord>, String> {
    state
        .db
        .list_audit_sessions(limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_calculate_split(
    state: State<'_, AppState>,
    input: SplitInput,
    language: Language,
    save_to_history: bool,
) -> Result<SplitComputationResponse, String> {
    let result = calculate_split(&input).map_err(|e| e.to_string())?;
    let discord_markdown = format_split_discord(&result, language);
    let csv = export_split_csv(&result).map_err(|e| e.to_string())?;
    let json = export_split_json(&result).map_err(|e| e.to_string())?;

    if save_to_history {
        let active_profile = state
            .db
            .get_active_guild_profile()
            .map_err(|e| e.to_string())?;
        let val_mode = match input.valuation {
            ValuationMode::TabDiscount { .. } => "tab_discount",
            ValuationMode::ManualClosedPrice { .. } => "manual_closed_price",
        };
        let record = SplitDbRecord {
            id: Uuid::new_v4().to_string(),
            session_id: None,
            guild_profile_id: Some(active_profile.id),
            title: if input.session_title.trim().is_empty() {
                input.activity.display_name(language).to_string()
            } else {
                input.session_title.trim().to_string()
            },
            activity_type: input.activity.as_str().to_string(),
            gross_silver: result.effective_gross_silver,
            valuation_mode: val_mode.to_string(),
            tab_discount_bps: result.tab_discount_bps,
            expenses_silver: result.expenses_total_silver,
            guild_tax_silver: result.guild_tax_silver,
            net_distributable_silver: result.total_players_payout_silver,
            input_json: serde_json::to_string(&input).map_err(|e| e.to_string())?,
            result_json: serde_json::to_string(&result).map_err(|e| e.to_string())?,
            discord_markdown: discord_markdown.clone(),
            created_at: Utc::now().to_rfc3339(),
        };
        state
            .db
            .save_split_record(&record)
            .map_err(|e| e.to_string())?;
    }

    Ok(SplitComputationResponse {
        result,
        discord_markdown,
        csv,
        json,
    })
}

#[tauri::command]
fn cmd_list_split_records(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<SplitDbRecord>, String> {
    state
        .db
        .list_split_records(limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_delete_split_record(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state
        .db
        .delete_split_record(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_save_ping_split(
    state: State<'_, AppState>,
    payload: SavePingSplitPayload,
) -> Result<PingSplitRecord, String> {
    let clean_id = payload
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let clean_title = if payload.title.trim().is_empty() {
        payload.activity_type.trim().to_string()
    } else {
        payload.title.trim().to_string()
    };
    let clean_activity = if payload.activity_type.trim().is_empty() {
        "world_boss".to_string()
    } else {
        payload.activity_type.trim().to_string()
    };

    let record = PingSplitRecord {
        id: clean_id,
        title: clean_title,
        activity_type: clean_activity,
        utc_stamp: payload.utc_stamp.trim().to_string(),
        gross_silver: payload.gross_silver.max(0),
        bank_repair_silver: payload.bank_repair_silver.max(0),
        net_chest_silver: payload.net_chest_silver.max(0),
        participants_count: payload.participants_count.max(1),
        party_cap: payload.party_cap.filter(|cap| *cap > 0),
        caller_pct: if payload.caller_pct.is_finite() {
            payload.caller_pct.clamp(0.0, 100.0)
        } else {
            0.0
        },
        caller_silver: payload.caller_silver.max(0),
        scout_count: payload.scout_count.max(0),
        scouts_total_silver: payload.scouts_total_silver.max(0),
        per_scout_silver: payload.per_scout_silver.max(0),
        distributable_silver: payload.distributable_silver.max(0),
        per_person_silver: payload.per_person_silver.max(0),
        missing_players_json: if payload.missing_players_json.trim().is_empty() {
            "[]".to_string()
        } else {
            payload.missing_players_json
        },
        discord_markdown: payload.discord_markdown,
        created_at: Utc::now().to_rfc3339(),
    };

    state
        .db
        .save_ping_split(&record)
        .map_err(|e| e.to_string())?;
    Ok(record)
}

#[tauri::command]
fn cmd_list_ping_splits(
    state: State<'_, AppState>,
    activity_type: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<PingSplitRecord>, String> {
    state
        .db
        .list_ping_splits(activity_type.as_deref(), limit.unwrap_or(100))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_delete_ping_split(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.db.delete_ping_split(&id).map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_search_market_catalog(
    state: State<'_, AppState>,
    query: String,
    tier: Option<u8>,
    limit: Option<usize>,
) -> Vec<CatalogItem> {
    state.catalog.search(&query, tier, limit.unwrap_or(25))
}

#[tauri::command]
fn cmd_get_market_catalog_status(state: State<'_, AppState>) -> CatalogStatus {
    state.catalog.status(None)
}

#[tauri::command]
async fn cmd_ensure_market_catalog(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<CatalogStatus, String> {
    Ok(state
        .catalog
        .ensure_loaded(force_refresh.unwrap_or(false))
        .await)
}

#[tauri::command]
async fn cmd_fetch_market_prices(
    state: State<'_, AppState>,
    payload: MarketFetchPayload,
) -> Result<MarketQueryResponse, String> {
    let config = state.db.get_app_config().map_err(|e| e.to_string())?;
    let req = MarketPriceRequest {
        server: payload.server,
        item_ids: &payload.item_ids,
        locations: &payload.locations,
        quality: payload.quality,
        force_refresh: payload.force_refresh,
        cache_only: payload.cache_only,
        ttl_secs: config.price_cache_ttl_secs,
    };
    state
        .aodp
        .fetch_multi_city_prices(&state.db, &state.catalog, &req)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_fetch_market_history(
    state: State<'_, AppState>,
    payload: MarketHistoryPayload,
) -> Result<MarketHistoryResponse, String> {
    let req = MarketHistoryRequest {
        server: payload.server,
        item_id: &payload.item_id,
        locations: &payload.locations,
        quality: payload.quality,
        days: payload.days,
    };
    state
        .aodp
        .fetch_item_price_history(&req)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_get_cache_stats(state: State<'_, AppState>) -> Result<CacheStats, String> {
    state.db.get_cache_stats().map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_clear_price_cache(state: State<'_, AppState>) -> Result<usize, String> {
    state.db.clear_price_cache().map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_search_killboard_guilds(
    state: State<'_, AppState>,
    server: AlbionServer,
    query: String,
) -> Result<Vec<GuildSearchHit>, String> {
    state
        .killboard
        .search_guilds(server, &query)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_search_killboard_players(
    state: State<'_, AppState>,
    server: AlbionServer,
    query: String,
) -> Result<Vec<PlayerSearchHit>, String> {
    state
        .killboard
        .search_players(server, &query)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_sync_player_profile(
    state: State<'_, AppState>,
    server: AlbionServer,
    nick: String,
    player_id: Option<String>,
) -> Result<PlayerProfileSnapshot, String> {
    let mut snapshot = state
        .killboard
        .sync_player_profile(server, &nick, player_id.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    enrich_snapshot_gear_values(&mut snapshot, &state.db);

    if let Ok(json) = serde_json::to_string(&snapshot) {
        let _ = state.db.set_setting_raw(PLAYER_PROFILE_CACHE_KEY, &json);
    }

    if let Ok(mut cfg) = state.db.get_app_config() {
        let switched_player = cfg.player_id.as_deref() != Some(snapshot.player_id.as_str());
        cfg.switch_player_avatar_scope(&snapshot.name);
        cfg.active_server = server;
        cfg.player_name = Some(snapshot.name.clone());
        cfg.player_id = Some(snapshot.player_id.clone());
        if let Some(weapon) = snapshot
            .latest_equipment
            .main_hand
            .as_ref()
            .map(|s| s.item_type.clone())
        {
            cfg.player_main_weapon = Some(weapon);
        } else if switched_player {
            cfg.player_main_weapon = None;
        }
        let _ = state.db.save_app_config(&cfg);
    }

    Ok(snapshot)
}

#[tauri::command]
async fn cmd_fetch_killboard_guild_members(
    state: State<'_, AppState>,
    server: AlbionServer,
    guild_id: String,
) -> Result<Vec<String>, String> {
    state
        .killboard
        .fetch_guild_members(server, &guild_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_fetch_cta_regears(
    state: State<'_, AppState>,
    payload: FetchRegearsPayload,
) -> Result<RegearFetchResponse, String> {
    let active_profile = state
        .db
        .get_active_guild_profile()
        .map_err(|e| e.to_string())?;
    let criteria = RegearFilterCriteria {
        server: payload.server,
        guild_id: payload.guild_id.as_deref(),
        guild_name: payload.guild_name.as_deref(),
        start_utc: payload.start_utc.as_deref(),
        end_utc: payload.end_utc.as_deref(),
        assist_threshold: payload.assist_threshold,
        guild_profile_id: Some(active_profile.id),
        role_allowances: &active_profile.regear.role_allowances,
    };
    state
        .killboard
        .fetch_cta_deaths(&state.db, &criteria)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_import_regears_json(
    state: State<'_, AppState>,
    payload: ImportRegearsJsonPayload,
) -> Result<RegearFetchResponse, String> {
    let active_profile = state
        .db
        .get_active_guild_profile()
        .map_err(|e| e.to_string())?;
    let criteria = RegearFilterCriteria {
        server: payload.server,
        guild_id: payload.guild_id.as_deref(),
        guild_name: payload.guild_name.as_deref(),
        start_utc: payload.start_utc.as_deref(),
        end_utc: payload.end_utc.as_deref(),
        assist_threshold: payload.assist_threshold,
        guild_profile_id: Some(active_profile.id),
        role_allowances: &active_profile.regear.role_allowances,
    };
    KillboardClient::import_offline_events_json(&state.db, &payload.raw_json, &criteria)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_list_regear_reviews(
    state: State<'_, AppState>,
    server: Option<AlbionServer>,
    limit: Option<usize>,
) -> Result<Vec<RegearReviewRecord>, String> {
    state
        .db
        .list_regear_reviews(server, limit.unwrap_or(200))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_update_regear_review(
    state: State<'_, AppState>,
    payload: UpdateRegearStatusPayload,
) -> Result<bool, String> {
    state
        .db
        .update_regear_review(
            payload.kill_event_id,
            &payload.status,
            &payload.reviewer_notes,
            payload.estimated_regear_silver.max(0),
        )
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let db_path = app_data_dir.join("pandora.sqlite");
            let db = Database::open(&db_path).map_err(|e| -> Box<dyn std::error::Error> {
                Box::new(e)
            })?;
            let catalog = Arc::new(ItemCatalog::open(&app_data_dir));
            if catalog.is_stale_or_fallback() {
                let bg_catalog = Arc::clone(&catalog);
                tauri::async_runtime::spawn(async move {
                    let _ = bg_catalog.ensure_loaded(false).await;
                });
            }
            app.manage(AppState {
                db,
                aodp: AodpClient::new(),
                catalog,
                killboard: KillboardClient::new(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap_app,
            save_app_config,
            save_guild_profile,
            set_active_guild_profile,
            export_guild_profile_json,
            import_guild_profile_json,
            cmd_parse_chest_log,
            cmd_parse_external_loot_log,
            cmd_parse_guild_members,
            cmd_run_audit,
            cmd_export_audit,
            cmd_save_audit_session,
            cmd_list_audit_sessions,
            cmd_calculate_split,
            cmd_list_split_records,
            cmd_delete_split_record,
            cmd_save_ping_split,
            cmd_list_ping_splits,
            cmd_delete_ping_split,
            cmd_search_market_catalog,
            cmd_get_market_catalog_status,
            cmd_ensure_market_catalog,
            cmd_fetch_market_prices,
            cmd_fetch_market_history,
            cmd_get_cache_stats,
            cmd_clear_price_cache,
            cmd_search_killboard_guilds,
            cmd_search_killboard_players,
            cmd_sync_player_profile,
            cmd_fetch_killboard_guild_members,
            cmd_fetch_cta_regears,
            cmd_import_regears_json,
            cmd_list_regear_reviews,
            cmd_update_regear_review,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Pandora application");
}
