pub mod api;
pub mod capture;
pub mod core;
pub mod economy;
pub mod lan_qr;
pub mod storage;

use std::collections::BTreeMap;
use std::sync::Arc;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};
use uuid::Uuid;

use crate::api::aodp::{
    default_history_time_scale, AodpClient, CatalogSlicePricesResponse, MarketHistoryRequest,
    MarketHistoryResponse, MarketPriceRequest, MarketQueryResponse,
};
use crate::api::battles::{
    BattleDetail, BattleKillDetail, BattleListResponse, BattleNotableKillsResponse, BattlePage, BattlesClient,
};
use crate::api::catalog::{
    CatalogBrowseRequest, CatalogBrowseResponse, CatalogItem, CatalogStatus, ItemCatalog,
};
use crate::api::killboard::{
    enrich_snapshot_gear_values, enrich_snapshot_inventory_names, GuildSearchHit, KillboardClient,
    PlayerProfileSnapshot, PlayerSearchHit, RegearFetchResponse, RegearFilterCriteria,
};
use crate::api::news::{
    validate_external_https_url, AlbionNewsClient, AlbionNewsResponse, AllServersStatusResponse,
    NewsArticleBodyResult, TranslateNewsPayload, TranslateNewsResult, NEWS_LIMIT,
};
use crate::api::recipes::{
    calculate_crafting_profit, CraftingProfitInput, CraftingProfitReport, CraftingRecipe,
    RecipeCatalog, RecipeCatalogStatus,
};
use crate::capture::source::{NetworkAdapterInfo, PermissionDiagnostic};
use crate::capture::tracker::{
    CombatLootLiveUpdate, ListenerStatusPayload, LiveSessionPayload, LiveTelemetrySnapshot,
};
use crate::capture::{CaptureManager, CaptureManagerInit};
use crate::capture::zvz::{ZvzControls, ZvzSnapshot};
use crate::core::config::{AlbionServer, AppConfig, RegionPlayerSession};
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
use crate::lan_qr::{LanQrManager, LanQrStatus};
use crate::storage::db::{
    AuditItemDbRow, AuditSessionRecord, CacheStats, Database, FarmingMonth,
    FarmingRange, FarmingSummary,
    MarketplaceCommentRecord, MarketplaceListingRecord, PingSplitRecord, RegearReviewRecord,
    SplitDbRecord, VerifiedLocalPlayer,
};

pub struct AppState {
    pub db: Arc<Database>,
    pub aodp: Arc<AodpClient>,
    pub battles: BattlesClient,
    pub catalog: Arc<ItemCatalog>,
    pub recipes: Arc<RecipeCatalog>,
    pub killboard: KillboardClient,
    pub news: AlbionNewsClient,
    pub capture: Arc<CaptureManager>,
    // One writer for config, login and worker replacement. The revision invalidates
    // pending profile lookups without holding the mutex across a network request.
    config_revision: tokio::sync::Mutex<u64>,
    temporary_storage: bool,
    pub lan_qr: LanQrManager,
    pub public_http: reqwest::Client,
}

const PLAYER_PROFILE_CACHE_KEY: &str = "player_profile_snapshot";
const SUPPORTERS_REMOTE_URL: &str =
    "https://raw.githubusercontent.com/giomarhuacho150/Endurance/main/supporters.json";

fn region_snapshot_cache_key(server: AlbionServer) -> String {
    format!("player_profile_snapshot_{}", server.as_str())
}

#[derive(Debug, Serialize)]
pub struct BootstrapPayload {
    pub temporary_storage: bool,
    pub config: AppConfig,
    pub active_profile: GuildProfile,
    pub profiles: Vec<GuildProfile>,
    pub default_presets: Vec<ActivityPreset>,
    pub player_snapshot: Option<PlayerProfileSnapshot>,
    pub region_snapshots: BTreeMap<String, PlayerProfileSnapshot>,
    pub verified_local_players: Vec<VerifiedLocalPlayer>,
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
pub struct CatalogSlicePricesPayload {
    pub server: AlbionServer,
    pub item_ids: Vec<String>,
    #[serde(default)]
    pub quality: u8,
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
    #[serde(default = "default_history_time_scale")]
    pub time_scale: u8,
}

fn default_history_days() -> usize {
    7
}

fn default_quality() -> u8 {
    0
}

fn default_listing_quality() -> u8 {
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

#[derive(Debug, Deserialize)]
pub struct CreateMarketplaceListingPayload {
    pub id: Option<String>,
    pub server: AlbionServer,
    pub kind: String,
    pub item_id: String,
    pub item_name_es: String,
    pub item_name_en: String,
    #[serde(default)]
    pub enchantment: u8,
    #[serde(default = "default_listing_quality")]
    pub quality: u8,
    #[serde(default = "default_true")]
    pub supports_quality: bool,
    #[serde(default = "default_quantity")]
    pub quantity: i64,
    pub price_silver: i64,
    pub city: String,
    pub seller_name: String,
    #[serde(default)]
    pub description: String,
    pub created_at_utc: Option<String>,
}

fn default_true() -> bool {
    true
}

fn default_quantity() -> i64 {
    1
}

#[derive(Debug, Deserialize)]
pub struct AddMarketplaceCommentPayload {
    pub listing_id: String,
    pub author_name: String,
    pub offer_silver: Option<i64>,
    pub message: String,
}

// Keep local reads off the GTK loop while the launch curtain is visible.
#[tauri::command(async)]
fn bootstrap_app(state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let config = state.db.get_app_config().map_err(|e| e.to_string())?;
    let profiles = state.db.list_guild_profiles().map_err(|e| e.to_string())?;
    let active_profile = profiles.first().cloned().unwrap_or_else(GuildProfile::default_profile);

    let mut region_snapshots: BTreeMap<String, PlayerProfileSnapshot> = BTreeMap::new();
    for srv in [AlbionServer::Americas, AlbionServer::Europe, AlbionServer::Asia] {
        let key = region_snapshot_cache_key(srv);
        if let Some(snap) = state
            .db
            .get_setting_raw(&key)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<PlayerProfileSnapshot>(&raw).ok())
        {
            if snap.server == srv && config
                .region_sessions
                .get(srv.as_str())
                .is_some_and(|sess| sess.player_id == snap.player_id)
            {
                region_snapshots.insert(srv.as_str().to_string(), snap);
            }
        }
    }

    // Legacy single-snapshot migration fallback if not yet stored under per-region key.
    if let Some(legacy_snap) = state
        .db
        .get_setting_raw(PLAYER_PROFILE_CACHE_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<PlayerProfileSnapshot>(&raw).ok())
    {
        let srv_key = legacy_snap.server.as_str().to_string();
        if !region_snapshots.contains_key(&srv_key)
            && config
                .region_sessions
                .get(&srv_key)
                .is_some_and(|sess| sess.player_id == legacy_snap.player_id)
        {
            region_snapshots.insert(srv_key, legacy_snap);
        }
    }

    let player_snapshot = region_snapshots
        .get(config.active_server.as_str())
        .cloned();
    let verified_local_players = state
        .db
        .list_verified_local_players()
        .unwrap_or_default();

    Ok(BootstrapPayload {
        temporary_storage: state.temporary_storage,
        config,
        active_profile,
        profiles,
        default_presets: ActivityPreset::all_defaults(),
        player_snapshot,
        region_snapshots,
        verified_local_players,
    })
}

#[tauri::command]
async fn save_app_config(
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<AppConfig, String> {
    let mut revision = state.config_revision.lock().await;
    *revision = revision.wrapping_add(1);
    let capture = Arc::clone(&state.capture);
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let clean = config.sanitized()?;
        db.save_app_config(&clean).map_err(|e| e.to_string())?;
        capture.select_profile(clean.active_server, clean.player_name.clone(), clean.player_main_weapon.clone());
        capture.configure(
            clean.live_capture_enabled,
            clean.capture_adapter.clone(),
            clean.capture_debug_log,
        );
        Ok(clean)
    })
    .await
    .map_err(|e| format!("Error al configurar la detección ({e})"))?
}

#[tauri::command]
async fn cmd_logout_region(
    state: State<'_, AppState>,
    server: AlbionServer,
) -> Result<AppConfig, String> {
    let mut revision = state.config_revision.lock().await;
    *revision = revision.wrapping_add(1);
    let mut cfg = state
        .db
        .get_app_config()
        .map_err(|e| e.to_string())?
        .sanitized()?;
    cfg.clear_region_session(server);
    let clean = cfg.sanitized()?;
    state.db.save_app_config(&clean).map_err(|e| e.to_string())?;
    state.capture.select_profile(clean.active_server, clean.player_name.clone(), clean.player_main_weapon.clone());
    let _ = state.db.delete_setting_raw(&region_snapshot_cache_key(server));
    if let Some(legacy) = state
        .db
        .get_setting_raw(PLAYER_PROFILE_CACHE_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<PlayerProfileSnapshot>(&raw).ok())
    {
        if legacy.server == server {
            let _ = state.db.delete_setting_raw(PLAYER_PROFILE_CACHE_KEY);
        }
    }
    Ok(clean)
}

#[tauri::command]
async fn save_guild_profile(
    state: State<'_, AppState>,
    mut profile: GuildProfile,
    set_active: bool,
) -> Result<GuildProfile, String> {
    let mut revision = state.config_revision.lock().await;
    *revision = revision.wrapping_add(1);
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
        let cfg = cfg.sanitized()?;
        state.db.save_app_config(&cfg).map_err(|e| e.to_string())?;
        state.capture.select_profile(cfg.active_server, cfg.player_name, cfg.player_main_weapon);
    }
    Ok(profile)
}

#[tauri::command]
async fn set_active_guild_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<GuildProfile, String> {
    let mut revision = state.config_revision.lock().await;
    *revision = revision.wrapping_add(1);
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
    let cfg = cfg.sanitized()?;
    state.db.save_app_config(&cfg).map_err(|e| e.to_string())?;
    state.capture.select_profile(cfg.active_server, cfg.player_name, cfg.player_main_weapon);
    Ok(active)
}

#[tauri::command]
fn export_guild_profile_json(profile: GuildProfile) -> Result<String, String> {
    profile.export_json().map_err(|e| e.to_string())
}

#[tauri::command]
async fn import_guild_profile_json(
    state: State<'_, AppState>,
    raw_json: String,
    set_active: bool,
) -> Result<GuildProfile, String> {
    let profile = GuildProfile::import_json(&raw_json).map_err(|e| e.to_string())?;
    save_guild_profile(state, profile, set_active).await
}

#[tauri::command]
async fn cmd_parse_chest_log(raw: String, time_filter: Option<ChestTimeFilter>) -> Result<ChestParseResult, String> {
    tokio::task::spawn_blocking(move || match time_filter {
        Some(filter) => parse_chest_log_filtered(&raw, &filter),
        None => parse_chest_log(&raw),
    }).await.map_err(|error| error.to_string())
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
async fn cmd_run_audit(state: State<'_, AppState>, input: AuditInput) -> Result<AuditReport, String> {
    let catalog = Arc::clone(&state.catalog);
    tokio::task::spawn_blocking(move || {
        let mut report = run_audit(&input);
        for item in &mut report.items {
            if item.item_id.is_none() {
                item.item_id = catalog.id_by_name(&item.item_name, item.enchantment);
            }
        }
        for withdrawal in &mut report.suspicious_withdrawals {
            if withdrawal.item_id.is_none() {
                withdrawal.item_id = catalog.id_by_name(&withdrawal.item_name, withdrawal.enchantment);
            }
        }
        report
    }).await.map_err(|error| error.to_string())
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
            format!("Auditoría {}", now.get(..10).unwrap_or(&now))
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
        participants_count: payload.participants_count.max(0),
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
fn cmd_browse_market_catalog(
    state: State<'_, AppState>,
    payload: CatalogBrowseRequest,
) -> CatalogBrowseResponse {
    state.catalog.browse(&payload)
}

#[tauri::command]
fn cmd_lookup_catalog_item(state: State<'_, AppState>, item_id: String) -> Option<CatalogItem> {
    state.catalog.get_by_id(&item_id)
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
async fn cmd_fetch_crafting_prices(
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
        .fetch_crafting_prices_batched(&state.db, &state.catalog, &req)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_fetch_catalog_slice_prices(
    state: State<'_, AppState>,
    payload: CatalogSlicePricesPayload,
) -> Result<CatalogSlicePricesResponse, String> {
    let config = state.db.get_app_config().map_err(|e| e.to_string())?;
    state
        .aodp
        .fetch_catalog_slice_prices(
            &state.db,
            payload.server,
            &payload.item_ids,
            payload.quality,
            config.price_cache_ttl_secs,
            payload.cache_only,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_get_crafting_recipe(
    state: State<'_, AppState>,
    item_id: String,
    enchantment: Option<u8>,
) -> Option<CraftingRecipe> {
    state
        .recipes
        .get_recipe(&state.catalog, &item_id, enchantment)
}

#[tauri::command]
async fn cmd_ensure_crafting_recipes(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<RecipeCatalogStatus, String> {
    Ok(state
        .recipes
        .ensure_loaded(force_refresh.unwrap_or(false))
        .await)
}

#[tauri::command]
fn cmd_calculate_crafting_profit(input: CraftingProfitInput) -> CraftingProfitReport {
    calculate_crafting_profit(&input)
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
        time_scale: payload.time_scale,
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
async fn cmd_weapon_history(
    state: State<'_, AppState>,
    server: AlbionServer,
    nick: String,
    event_ids: Vec<i64>,
) -> Result<Option<Vec<api::murder_ledger::WeaponStat>>, String> {
    Ok(api::murder_ledger::history(
        Arc::clone(&state.db),
        &state.public_http,
        &state.catalog,
        server,
        &nick,
        &event_ids,
    )
    .await)
}

#[tauri::command]
async fn cmd_sync_player_profile(
    state: State<'_, AppState>,
    server: AlbionServer,
    nick: String,
    player_id: Option<String>,
) -> Result<PlayerProfileSnapshot, String> {
    let request = {
        let mut revision = state.config_revision.lock().await;
        *revision = revision.wrapping_add(1);
        *revision
    };
    let mut snapshot = state
        .killboard
        .sync_player_profile(server, &nick, player_id.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    enrich_snapshot_gear_values(&mut snapshot, &state.db);
    enrich_snapshot_inventory_names(&mut snapshot, &state.catalog);

    let revision = state.config_revision.lock().await;
    if request != *revision {
        return Err("La selección de personaje ha cambiado".into());
    }
    let mut cfg = state.db.get_app_config().map_err(|e| e.to_string())?;
    let prev_weapon = cfg.region_sessions.get(server.as_str())
        .filter(|s| s.player_id == snapshot.player_id)
        .and_then(|s| s.player_main_weapon.clone());
    let weapon = snapshot.latest_equipment.main_hand.as_ref()
        .map(|s| s.item_type.clone()).or(prev_weapon);
    cfg.set_region_session(server, RegionPlayerSession {
        player_name: snapshot.name.clone(),
        player_id: snapshot.player_id.clone(),
        player_main_weapon: weapon,
    });
    let cfg = cfg.sanitized()?;
    if cfg.active_region_session().is_none() {
        return Err("El perfil recibido no es válido".into());
    }
    state.db.save_app_config(&cfg).map_err(|e| e.to_string())?;
    if let Ok(json) = serde_json::to_string(&snapshot) {
        let _ = state.db.set_setting_raw(&region_snapshot_cache_key(server), &json);
        let _ = state.db.set_setting_raw(PLAYER_PROFILE_CACHE_KEY, &json);
    }
    state.capture.select_profile(cfg.active_server, cfg.player_name, cfg.player_main_weapon);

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

#[tauri::command]
fn cmd_list_marketplace_listings(
    state: State<'_, AppState>,
    server: Option<AlbionServer>,
) -> Result<Vec<MarketplaceListingRecord>, String> {
    state
        .db
        .list_marketplace_listings(server)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_create_marketplace_listing(
    state: State<'_, AppState>,
    payload: CreateMarketplaceListingPayload,
) -> Result<MarketplaceListingRecord, String> {
    let kind = if payload.kind.eq_ignore_ascii_case("buy") {
        "buy".to_string()
    } else {
        "sell".to_string()
    };
    let clean_id = payload
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let created_at_utc = payload
        .created_at_utc
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d %H:%M").to_string());

    let record = MarketplaceListingRecord {
        id: clean_id,
        server: payload.server,
        kind,
        item_id: payload.item_id.trim().to_string(),
        item_name_es: payload.item_name_es.trim().to_string(),
        item_name_en: payload.item_name_en.trim().to_string(),
        enchantment: payload.enchantment.min(4),
        quality: payload.quality.clamp(1, 5),
        supports_quality: payload.supports_quality,
        quantity: payload.quantity.max(1),
        price_silver: payload.price_silver.max(1),
        city: payload.city.trim().to_string(),
        seller_name: if payload.seller_name.trim().is_empty() {
            "Jugador".to_string()
        } else {
            payload.seller_name.trim().to_string()
        },
        description: payload.description.trim().to_string(),
        created_at_utc,
        comments: Vec::new(),
    };
    state
        .db
        .save_marketplace_listing(&record)
        .map_err(|e| e.to_string())?;
    Ok(record)
}

#[tauri::command]
fn cmd_delete_marketplace_listing(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    state
        .db
        .delete_marketplace_listing(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_add_marketplace_comment(
    state: State<'_, AppState>,
    payload: AddMarketplaceCommentPayload,
) -> Result<MarketplaceCommentRecord, String> {
    let msg = payload.message.trim().to_string();
    let offer = payload.offer_silver.filter(|v| *v > 0);
    if msg.is_empty() && offer.is_none() {
        return Err("Escribe un comentario o una oferta.".to_string());
    }
    let comment = MarketplaceCommentRecord {
        id: Uuid::new_v4().to_string(),
        listing_id: payload.listing_id.trim().to_string(),
        author_name: if payload.author_name.trim().is_empty() {
            "Jugador".to_string()
        } else {
            payload.author_name.trim().to_string()
        },
        offer_silver: offer,
        message: msg,
        created_at_utc: Utc::now().format("%Y-%m-%d %H:%M").to_string(),
    };
    state
        .db
        .add_marketplace_comment(&comment)
        .map_err(|e| e.to_string())?;
    Ok(comment)
}

#[tauri::command]
fn cmd_delete_marketplace_comment(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    state
        .db
        .delete_marketplace_comment(&id)
        .map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
pub struct ConfigureLiveCapturePayload {
    pub enabled: bool,
    #[serde(default)]
    pub adapter_id: Option<String>,
    #[serde(default)]
    pub debug_log_enabled: bool,
}

#[tauri::command]
fn cmd_get_live_session_state(state: State<'_, AppState>) -> LiveSessionPayload {
    state.capture.current_session()
}

#[tauri::command]
fn cmd_get_combat_loot_live_state(state: State<'_, AppState>) -> CombatLootLiveUpdate {
    state.capture.current_combat_loot()
}

#[tauri::command]
fn cmd_get_zvz_state(state: State<'_, AppState>, session_id: Option<String>, revision: Option<u64>) -> Option<ZvzSnapshot> {
    state.capture.zvz_snapshot(session_id.as_deref(), revision)
}

#[tauri::command]
fn cmd_update_zvz(state: State<'_, AppState>, controls: ZvzControls) -> ZvzSnapshot {
    state.capture.update_zvz(controls)
}

#[tauri::command]
async fn cmd_sync_zvz_roster(state: State<'_, AppState>) -> Result<(), String> {
    state.capture.sync_zvz_roster(&state.killboard).await;
    Ok(())
}

#[tauri::command]
fn cmd_get_listener_status(state: State<'_, AppState>) -> ListenerStatusPayload {
    state.capture.current_status()
}

#[tauri::command]
fn cmd_list_network_adapters(state: State<'_, AppState>) -> Vec<NetworkAdapterInfo> {
    state.capture.list_adapters()
}

#[tauri::command]
fn cmd_get_capture_diagnostic(state: State<'_, AppState>) -> PermissionDiagnostic {
    state.capture.permission_diagnostic()
}

#[tauri::command]
async fn cmd_configure_live_capture(
    state: State<'_, AppState>,
    payload: ConfigureLiveCapturePayload,
) -> Result<ListenerStatusPayload, String> {
    let _update = state.config_revision.lock().await;
    let capture = Arc::clone(&state.capture);
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let mut cfg = db
            .get_app_config()
            .map_err(|e| e.to_string())?
            .sanitized()?;
        cfg.live_capture_enabled = payload.enabled;
        cfg.capture_adapter = payload
            .adapter_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
            .map(ToOwned::to_owned);
        cfg.capture_debug_log = payload.debug_log_enabled;
        let clean = cfg.sanitized()?;
        db.save_app_config(&clean).map_err(|e| e.to_string())?;

        Ok(capture.configure(
            clean.live_capture_enabled,
            clean.capture_adapter,
            clean.capture_debug_log,
        ))
    })
    .await
    .map_err(|e| format!("Error al configurar la detección ({e})"))?
}

#[tauri::command]
async fn cmd_authorize_live_capture(
    state: State<'_, AppState>,
) -> Result<ListenerStatusPayload, String> {
    let _update = state.config_revision.lock().await;
    let capture = Arc::clone(&state.capture);
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let status = capture.authorize_live_capture()?;
        if let Ok(raw_cfg) = db.get_app_config() {
            if let Ok(mut cfg) = raw_cfg.sanitized() {
                if cfg.live_capture_enabled != status.enabled {
                    cfg.live_capture_enabled = status.enabled;
                    let _ = db.save_app_config(&cfg);
                }
            }
        }
        Ok(status)
    })
    .await
    .map_err(|e| format!("Error iniciando autorización ({e})"))?
}

#[tauri::command]
fn cmd_reset_live_session(state: State<'_, AppState>) -> LiveTelemetrySnapshot {
    state.capture.reset_session()
}

#[tauri::command]
fn cmd_adopt_detected_capture(state: State<'_, AppState>) -> LiveTelemetrySnapshot {
    state.capture.adopt_detected_session()
}

#[tauri::command]
async fn cmd_get_farming_month(
    state: State<'_, AppState>,
    server: AlbionServer,
    player_name: String,
    month: String,
) -> Result<FarmingMonth, String> {
    let db = Arc::clone(&state.db);
    let capture = Arc::clone(&state.capture);
    tokio::task::spawn_blocking(move || {
        capture.flush_pending_farming();
        db.farming_month(server, &player_name, &month)
    })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_get_farming_summary(
    state: State<'_, AppState>,
    server: AlbionServer,
    player_name: String,
    range: String,
) -> Result<FarmingSummary, String> {
    state.capture.flush_pending_farming();
    let parsed_range = FarmingRange::parse_lossy(&range);
    state
        .db
        .get_farming_summary(server, &player_name, parsed_range)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_list_verified_local_players(
    state: State<'_, AppState>,
) -> Result<Vec<VerifiedLocalPlayer>, String> {
    state
        .db
        .list_verified_local_players()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_reload_capture_opcodes(state: State<'_, AppState>) -> Result<String, String> {
    state.capture.reload_opcodes()
}

#[tauri::command]
fn cmd_get_lan_qr_status(state: State<'_, AppState>) -> LanQrStatus {
    state.lan_qr.status()
}

#[tauri::command]
async fn cmd_start_lan_qr(
    state: State<'_, AppState>,
    language: Option<Language>,
) -> Result<LanQrStatus, String> {
    let lang = match language {
        Some(l) => l,
        None => state
            .db
            .get_app_config()
            .map(|c| c.language)
            .unwrap_or(Language::Es),
    };
    state.lan_qr.start(lang).await
}

#[tauri::command]
async fn cmd_stop_lan_qr(state: State<'_, AppState>) -> Result<LanQrStatus, String> {
    Ok(state.lan_qr.stop().await)
}

#[tauri::command]
fn cmd_update_lan_qr_prefs(
    state: State<'_, AppState>,
    view_mode: String,
    keep_screen_awake: bool,
) -> LanQrStatus {
    state.lan_qr.update_prefs(&view_mode, keep_screen_awake)
}

#[tauri::command]
async fn cmd_fetch_albion_news(
    state: State<'_, AppState>,
    language: Option<Language>,
    force_refresh: Option<bool>,
    limit: Option<usize>,
) -> Result<AlbionNewsResponse, String> {
    let lang = match language {
        Some(l) => l,
        None => state
            .db
            .get_app_config()
            .map(|c| c.language)
            .unwrap_or(Language::Es),
    };
    Ok(state
        .news
        .fetch_news(lang, force_refresh.unwrap_or(false), limit.unwrap_or(NEWS_LIMIT))
        .await)
}

#[tauri::command]
async fn cmd_translate_news_text(
    state: State<'_, AppState>,
    payload: TranslateNewsPayload,
) -> Result<TranslateNewsResult, String> {
    state
        .news
        .translate_texts_with_db(Some(&state.db), &payload)
        .await
}

#[tauri::command]
async fn cmd_fetch_news_article_body(
    state: State<'_, AppState>,
    url: String,
    title: String,
) -> Result<NewsArticleBodyResult, String> {
    state
        .news
        .fetch_article_body(Some(&state.db), &url, &title)
        .await
}

#[tauri::command]
async fn cmd_fetch_server_status(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<AllServersStatusResponse, String> {
    Ok(state
        .news
        .fetch_server_status(force_refresh.unwrap_or(false))
        .await)
}

#[tauri::command]
async fn cmd_fetch_battles(
    state: State<'_, AppState>,
    server: AlbionServer,
    scope: Option<String>,
    guild_id: Option<String>,
    query: Option<String>,
    force_refresh: Option<bool>,
    page: Option<BattlePage>,
) -> Result<BattleListResponse, String> {
    if let Some(page) = page {
        return state.battles.fetch_more_battles(
            server,
            scope.as_deref().unwrap_or("recent"),
            guild_id.as_deref(),
            query.as_deref(),
            page,
        ).await;
    }
    state
        .battles
        .fetch_battles(
            server,
            scope.as_deref().unwrap_or("recent"),
            guild_id.as_deref(),
            query.as_deref(),
            force_refresh.unwrap_or(false),
        )
        .await
}

#[tauri::command]
async fn cmd_fetch_battle_detail(
    state: State<'_, AppState>,
    server: AlbionServer,
    battle_id: i64,
) -> Result<BattleDetail, String> {
    state.battles.fetch_battle_detail(server, battle_id).await
}

#[tauri::command]
async fn cmd_session_kill_fame(
    state: State<'_, AppState>, server: AlbionServer, id: String, guild: bool, since: i64,
) -> Result<std::collections::BTreeMap<String, i64>, String> {
    state.killboard.session_kill_fame(server, &id, guild, since).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_fetch_kill_detail(
    state: State<'_, AppState>,
    server: AlbionServer,
    event_id: i64,
) -> Result<BattleKillDetail, String> {
    let mut detail = state.battles.fetch_kill_detail(server, event_id).await?;
    for item in &mut detail.victim_inventory {
        (item.name_en, item.name_es) = state.catalog.resolve_display_names(&item.type_id);
    }
    Ok(detail)
}

#[tauri::command]
async fn cmd_fetch_battle_notable_kills(
    state: State<'_, AppState>,
    server: AlbionServer,
    battle_id: i64,
) -> Result<BattleNotableKillsResponse, String> {
    state
        .battles
        .fetch_battle_notable_kills(server, battle_id)
        .await
}

#[tauri::command]
async fn cmd_fetch_supporters(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let resp = state
        .public_http
        .get(SUPPORTERS_REMOTE_URL)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| "No se pudo actualizar la lista de colaboradores.")?;
    let data = api::http::json_bytes(resp, 512 * 1024).await?;
    serde_json::from_slice(&data).map_err(|_| "Lista de colaboradores incompleta.".into())
}

// WebKit cannot export a canvas containing cross-origin Albion sprites.
// Only canonical item IDs and quality leave the app, never audit data or arbitrary URLs.
#[tauri::command]
async fn cmd_get_audit_sprite(
    state: State<'_, AppState>,
    item_id: String,
    quality: u8,
) -> Result<tauri::ipc::Response, String> {
    let canonical = api::catalog::sanitize_market_item_id(&item_id);
    if canonical.is_empty() || canonical.starts_with("ITEM_") {
        return Err("Objeto no válido".into());
    }
    let id = canonical.replace('@', "%40");
    let quality = if api::catalog::item_supports_quality(&canonical) {
        quality.clamp(1, 5)
    } else {
        1
    };
    let mut response = state
        .public_http
        .get(format!(
            "https://render.albiononline.com/v1/item/{id}.png?quality={quality}&size=128"
        ))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "Imagen no disponible.")?;
    let mut png = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Imagen no disponible.")? {
        if png.len().saturating_add(chunk.len()) > 512 * 1024 {
            return Err("Icono demasiado grande".into());
        }
        png.extend_from_slice(&chunk);
    }
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Icono no válido".into());
    }
    Ok(tauri::ipc::Response::new(png))
}

#[tauri::command]
async fn cmd_save_audit_card(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<&'static str, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Se esperaba una tarjeta PNG".into());
    };
    if bytes.len() > 16 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Tarjeta no válida".into());
    }
    let data = bytes.clone();
    tokio::task::spawn_blocking(move || storage::exports::save_export(&app, None, &data))
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
const APPIMAGE_STRIP_ENV_VARS: &[&str] = &[
    "LD_PRELOAD",
    "APPIMAGE",
    "APPDIR",
    "OWD",
    "ARGV0",
    "GIO_MODULE_DIR",
    "GIO_EXTRA_MODULES",
    "GSETTINGS_SCHEMA_DIR",
    "GTK_PATH",
    "GTK_EXE_PREFIX",
    "GTK_DATA_PREFIX",
    "GDK_PIXBUF_MODULE_FILE",
    "GDK_PIXBUF_MODULEDIR",
    "PERLLIB",
    "PYTHONHOME",
    "PYTHONPATH",
];

#[cfg(target_os = "linux")]
fn linux_appimage_dir() -> (bool, Option<String>) {
    let appdir = std::env::var("APPDIR").ok().filter(|v| !v.is_empty());
    let has_appimage = appdir.is_some()
        || std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty());
    (has_appimage, appdir)
}

#[cfg(target_os = "linux")]
fn linux_forced_x11_under_wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
        && std::env::var("GDK_BACKEND").as_deref() == Ok("x11")
}

#[cfg(target_os = "linux")]
fn filtered_appdir_path_var(var_name: &str, appdir: &str) -> Option<Option<std::ffi::OsString>> {
    let raw = std::env::var_os(var_name)?;
    let appdir_path = std::path::Path::new(appdir);
    let kept: Vec<std::path::PathBuf> = std::env::split_paths(&raw)
        .filter(|entry| !entry.as_os_str().is_empty() && !entry.starts_with(appdir_path))
        .collect();
    if kept.is_empty() {
        Some(None)
    } else {
        std::env::join_paths(kept).ok().map(Some)
    }
}

#[cfg(target_os = "linux")]
fn filter_appdir_paths(var_name: &str, appdir: &str, remove_if_empty: bool, cmd: &mut std::process::Command) {
    match filtered_appdir_path_var(var_name, appdir) {
        Some(Some(joined)) => {
            cmd.env(var_name, joined);
        }
        Some(None) if remove_if_empty => {
            cmd.env_remove(var_name);
        }
        _ => {}
    }
}

#[cfg(target_os = "linux")]
fn configure_linux_launch_context(ctx: &gtk::gdk::AppLaunchContext) {
    use gtk::gio::prelude::AppLaunchContextExt;

    ctx.unsetenv("WEBKIT_DISABLE_DMABUF_RENDERER");
    ctx.unsetenv("WEBKIT_DISABLE_COMPOSITING_MODE");

    if linux_forced_x11_under_wayland() {
        ctx.unsetenv("GDK_BACKEND");
    }

    let (has_appimage, appdir) = linux_appimage_dir();
    if has_appimage {
        match std::env::var_os("APPIMAGE_ORIGINAL_LD_LIBRARY_PATH").filter(|v| !v.is_empty()) {
            Some(orig) => ctx.setenv("LD_LIBRARY_PATH", orig),
            None => ctx.unsetenv("LD_LIBRARY_PATH"),
        }
        for key in APPIMAGE_STRIP_ENV_VARS {
            ctx.unsetenv(key);
        }
        if let Some(dir) = appdir.as_deref() {
            for (var, remove_if_empty) in [
                ("PATH", false),
                ("XDG_DATA_DIRS", false),
                ("QT_PLUGIN_PATH", true),
                ("QML2_IMPORT_PATH", true),
            ] {
                match filtered_appdir_path_var(var, dir) {
                    Some(Some(joined)) => ctx.setenv(var, joined),
                    Some(None) if remove_if_empty => ctx.unsetenv(var),
                    _ => {}
                }
            }
        }
    }
}

// The IPC invocation runs after the originating GTK event. Preserve just
// the timestamp of a recent interaction, never the key or mouse coordinates.
#[cfg(target_os = "linux")]
thread_local! {
    static LAST_INPUT: std::cell::Cell<Option<(std::time::Instant, u32)>> = const { std::cell::Cell::new(None) };
}

#[cfg(target_os = "linux")]
fn activation_time() -> u32 {
    LAST_INPUT.with(|last| last.get())
        .filter(|(at, _)| at.elapsed() < std::time::Duration::from_secs(2))
        .map_or_else(gtk::current_event_time, |(_, time)| time)
}

#[cfg(target_os = "linux")]
fn build_linux_launch_context(
    gtk_window: Option<&gtk::ApplicationWindow>,
) -> Option<gtk::gdk::AppLaunchContext> {
    use gtk::prelude::WidgetExt;

    let screen = gtk_window
        .and_then(|win| win.screen())
        .or_else(gtk::gdk::Screen::default);
    let display = screen
        .as_ref()
        .map(|s| s.display())
        .or_else(gtk::gdk::Display::default)?;
    let ctx = display.app_launch_context()?;
    if let Some(screen) = screen.as_ref() {
        ctx.set_screen(screen);
    }
    ctx.set_timestamp(activation_time());
    configure_linux_launch_context(&ctx);
    Some(ctx)
}

#[cfg(target_os = "linux")]
fn request_linux_activation_token(
    gtk_window: Option<&gtk::ApplicationWindow>,
) -> Option<String> {
    use gtk::gio::prelude::AppLaunchContextExt;

    let ctx = build_linux_launch_context(gtk_window)?;
    let app_info = gtk::gio::AppInfo::default_for_uri_scheme("https");
    ctx.startup_notify_id(app_info.as_ref(), &[])
        .map(|token| token.to_string())
        .filter(|token| !token.is_empty())
}

#[cfg(target_os = "linux")]
fn open_url_via_gtk_on_main_thread(
    app: &tauri::AppHandle,
    invoking_window: &tauri::WebviewWindow,
    safe_url: &str,
) -> Result<(), (String, Option<String>)> {
    let target_window = if invoking_window.is_focused().unwrap_or(false) {
        invoking_window.clone()
    } else {
        app.webview_windows()
            .into_values()
            .find(|candidate| candidate.is_focused().unwrap_or(false))
            .unwrap_or_else(|| invoking_window.clone())
    };
    let gtk_window = target_window.gtk_window().ok();
    let err = match gtk::show_uri_on_window(gtk_window.as_ref(), safe_url, activation_time()) {
        Ok(()) => return Ok(()),
        Err(err) => err,
    };

    // AppImage runtimes can need a cleaned environment for the system handler.
    if linux_appimage_dir().0 || linux_forced_x11_under_wayland() {
        if let Some(ctx) = build_linux_launch_context(gtk_window.as_ref()) {
            if gtk::gio::AppInfo::launch_default_for_uri(safe_url, Some(&ctx)).is_ok() {
                return Ok(());
            }
        }
    }
    let token = request_linux_activation_token(gtk_window.as_ref());
    Err((format!("gtk::show_uri_on_window: {err}"), token))
}

#[cfg(target_os = "linux")]
fn is_safe_gvariant_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 256
        && token
            .bytes()
            .all(|b| b.is_ascii_graphic() && b != b'\'' && b != b'"' && b != b'\\')
}

#[cfg(target_os = "linux")]
fn configure_linux_opener_command(cmd: &mut std::process::Command, activation_token: Option<&str>) {
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);

    // Preserve XDG_ACTIVATION_TOKEN, DESKTOP_STARTUP_ID and KDE_* session variables;
    // when GDK minted a fresh activation token, attach it explicitly for KWin focus handoff.
    if let Some(token) = activation_token.filter(|t| !t.is_empty()) {
        cmd.env("XDG_ACTIVATION_TOKEN", token);
        cmd.env("DESKTOP_STARTUP_ID", token);
    }

    cmd.env_remove("WEBKIT_DISABLE_DMABUF_RENDERER");
    cmd.env_remove("WEBKIT_DISABLE_COMPOSITING_MODE");

    if linux_forced_x11_under_wayland() {
        cmd.env_remove("GDK_BACKEND");
    }

    let (has_appimage, appdir) = linux_appimage_dir();

    if has_appimage {
        match std::env::var_os("APPIMAGE_ORIGINAL_LD_LIBRARY_PATH").filter(|v| !v.is_empty()) {
            Some(orig) => {
                cmd.env("LD_LIBRARY_PATH", orig);
            }
            None => {
                cmd.env_remove("LD_LIBRARY_PATH");
            }
        }
        for key in APPIMAGE_STRIP_ENV_VARS {
            cmd.env_remove(key);
        }
        if let Some(dir) = appdir.as_deref() {
            filter_appdir_paths("PATH", dir, false, cmd);
            filter_appdir_paths("XDG_DATA_DIRS", dir, false, cmd);
            filter_appdir_paths("QT_PLUGIN_PATH", dir, true, cmd);
            filter_appdir_paths("QML2_IMPORT_PATH", dir, true, cmd);
        }
    }
}

#[cfg(target_os = "linux")]
fn run_linux_opener_bounded(mut cmd: std::process::Command, label: &str) -> Result<(), String> {
    let mut child = cmd.spawn().map_err(|e| format!("{label}: {e}"))?;
    for _ in 0..18 {
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    return Ok(());
                }
                return Err(format!("{label} exited with {status}"));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(e) => return Err(format!("{label}: {e}")),
        }
    }
    // Still running after 900ms (launcher exec'd the browser directly).
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn run_simple_opener_bounded(mut cmd: std::process::Command, label: &str) -> Result<(), String> {
    use std::process::Stdio;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("{label}: {e}"))?;
    for _ in 0..18 {
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    return Ok(());
                }
                return Err(format!("{label} exited with {status}"));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(e) => return Err(format!("{label}: {e}")),
        }
    }
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(target_os = "linux")]
fn launch_external_browser(
    safe_url: &str,
    activation_token: Option<&str>,
    prior_error: Option<String>,
) -> Result<(), String> {
    let mut errors: Vec<String> = Vec::new();
    if let Some(err) = prior_error {
        errors.push(err);
    }

    // 1. Standard xdg-open
    let mut xdg = std::process::Command::new("xdg-open");
    xdg.arg(safe_url);
    configure_linux_opener_command(&mut xdg, activation_token);
    match run_linux_opener_bounded(xdg, "xdg-open") {
        Ok(()) => return Ok(()),
        Err(e) => errors.push(e),
    }

    // 2. GLib gio open
    let mut gio = std::process::Command::new("gio");
    gio.args(["open", safe_url]);
    configure_linux_opener_command(&mut gio, activation_token);
    match run_linux_opener_bounded(gio, "gio") {
        Ok(()) => return Ok(()),
        Err(e) => errors.push(e),
    }

    // 3. FreeDesktop Portal OpenURI (Wayland/sandbox friendly)
    let portal_options = activation_token
        .filter(|t| is_safe_gvariant_token(t))
        .map(|t| format!("{{'activation_token': <'{t}'>}}"))
        .unwrap_or_else(|| "{}".to_string());
    let mut gdbus = std::process::Command::new("gdbus");
    gdbus.args([
        "call",
        "--session",
        "--dest",
        "org.freedesktop.portal.Desktop",
        "--object-path",
        "/org/freedesktop/portal/desktop",
        "--method",
        "org.freedesktop.portal.OpenURI.OpenURI",
        "--timeout",
        "4",
        "",
        safe_url,
        &portal_options,
    ]);
    configure_linux_opener_command(&mut gdbus, activation_token);
    match run_linux_opener_bounded(gdbus, "gdbus") {
        Ok(()) => return Ok(()),
        Err(e) => errors.push(e),
    }

    // 4. Default HTTPS .desktop handler via xdg-mime + gtk-launch
    let mut mime = std::process::Command::new("xdg-mime");
    mime.args(["query", "default", "x-scheme-handler/https"]);
    configure_linux_opener_command(&mut mime, activation_token);
    mime.stdout(std::process::Stdio::piped());
    if let Ok(output) = mime.output() {
        if output.status.success() {
            let desktop_id = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if desktop_id.ends_with(".desktop") && !desktop_id.starts_with('-') && !desktop_id.contains('/') {
                let mut launch = std::process::Command::new("gtk-launch");
                launch.args([desktop_id.as_str(), safe_url]);
                configure_linux_opener_command(&mut launch, activation_token);
                match run_linux_opener_bounded(launch, "gtk-launch") {
                    Ok(()) => return Ok(()),
                    Err(e) => errors.push(e),
                }
            }
        }
    }

    // 5. Direct browser binary fallback
    let mut browser_candidates: Vec<String> = Vec::new();
    if let Ok(env_browser) = std::env::var("BROWSER") {
        for entry in env_browser.split(':') {
            let candidate = entry.trim();
            if !candidate.is_empty() && !candidate.contains("xdg-open") {
                browser_candidates.push(candidate.to_string());
            }
        }
    }
    for fallback in [
        "sensible-browser",
        "x-www-browser",
        "firefox",
        "zen-browser",
        "chromium",
        "brave",
        "google-chrome-stable",
        "vivaldi-stable",
    ] {
        browser_candidates.push(fallback.to_string());
    }
    for browser in browser_candidates {
        let mut cmd = std::process::Command::new(&browser);
        cmd.arg(safe_url);
        configure_linux_opener_command(&mut cmd, activation_token);
        match run_linux_opener_bounded(cmd, &browser) {
            Ok(()) => return Ok(()),
            Err(e) => errors.push(e),
        }
    }

    eprintln!("No se pudo abrir el navegador tras {} intentos.", errors.len());
    Err("No se pudo abrir el navegador predeterminado.".to_string())
}

#[cfg(target_os = "macos")]
fn launch_external_browser(safe_url: &str) -> Result<(), String> {
    let mut cmd = std::process::Command::new("open");
    cmd.arg(safe_url);
    run_simple_opener_bounded(cmd, "open")
        .map_err(|e| format!("No se pudo abrir el navegador ({e})"))
}

#[cfg(target_os = "windows")]
fn launch_external_browser(safe_url: &str) -> Result<(), String> {
    let mut cmd = std::process::Command::new("rundll32");
    cmd.args(["url.dll,FileProtocolHandler", safe_url]);
    run_simple_opener_bounded(cmd, "rundll32")
        .map_err(|e| format!("No se pudo abrir el navegador ({e})"))
}

#[tauri::command]
async fn cmd_check_app_update() -> Option<api::updates::UpdateCheck> {
    api::updates::check().await
}

#[tauri::command]
async fn cmd_download_app_update(
    app: tauri::AppHandle,
    tag: String,
    asset_name: String,
) -> Result<api::updates::UpdateDownloadResult, String> {
    api::updates::download_asset(&app, &tag, &asset_name).await
}

#[tauri::command]
async fn cmd_open_external_url(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    url: String,
) -> Result<(), String> {
    let safe_url = validate_external_https_url(&url)?;

    #[cfg(target_os = "linux")]
    {
        let url_for_gtk = safe_url.clone();
        let app_for_main = app.clone();
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), (String, Option<String>)>>();

        let dispatch_err = app
            .run_on_main_thread(move || {
                let outcome =
                    open_url_via_gtk_on_main_thread(&app_for_main, &window, &url_for_gtk);
                let _ = tx.send(outcome);
            })
            .err();

        let (prior_error, activation_token) = if let Some(err) = dispatch_err {
            (Some(format!("run_on_main_thread: {err}")), None)
        } else {
            match rx.await {
                Ok(Ok(())) => return Ok(()),
                Ok(Err((err, token))) => (Some(err), token),
                Err(err) => (Some(format!("gtk main-thread channel: {err}")), None),
            }
        };

        tokio::task::spawn_blocking(move || {
            launch_external_browser(&safe_url, activation_token.as_deref(), prior_error)
        })
        .await
        .map_err(|e| format!("No se pudo abrir el navegador ({e})"))?
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (&app, &window);
        tokio::task::spawn_blocking(move || launch_external_browser(&safe_url))
            .await
            .map_err(|e| format!("No se pudo abrir el navegador ({e})"))?
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    {
        gtk::glib::set_prgname(Some("endurance"));
        if let Err(error) = gtk::init() {
            eprintln!("No se pudo iniciar el entorno gráfico de Endurance ({error})");
            return;
        }
        gtk::gdk::set_program_class("endurance");
    }
    match tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let app_config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| app_data_dir.clone());
            let db_path = app_data_dir.join("endurance.sqlite");
            let (db, temporary_storage) = Database::open_or_temporary(&db_path)?;
            let db = Arc::new(db);
            let catalog = Arc::new(ItemCatalog::open(&app_data_dir));
            if catalog.is_stale_or_fallback() {
                let bg_catalog = Arc::clone(&catalog);
                tauri::async_runtime::spawn(async move {
                    let _ = bg_catalog.ensure_loaded(false).await;
                });
            }
            let recipes = Arc::new(RecipeCatalog::open(&app_data_dir));
            if recipes.is_stale_or_empty() {
                let bg_recipes = Arc::clone(&recipes);
                tauri::async_runtime::spawn(async move {
                    let _ = bg_recipes.ensure_loaded(false).await;
                });
            }
            let initial_cfg = db.get_app_config().unwrap_or_default();
            let capture = Arc::new(CaptureManager::new(CaptureManagerInit {
                app_handle: app.handle().clone(),
                db: Arc::clone(&db),
                catalog: Arc::clone(&catalog),
                app_data_dir,
                app_config_dir,
                initial_server: initial_cfg.active_server,
                initial_player_hint: initial_cfg.player_name.clone(),
                initial_weapon_hint: initial_cfg.player_main_weapon.clone(),
                initial_enabled: initial_cfg.live_capture_enabled,
                initial_adapter: initial_cfg.capture_adapter.clone(),
                initial_debug_log: initial_cfg.capture_debug_log,
            }));
            let aodp = Arc::new(AodpClient::new());
            capture.start_loot_pricing(Arc::clone(&aodp));
            let lan_qr = LanQrManager::new(app.handle().clone(), Arc::clone(&capture));
            let public_http = reqwest::Client::builder()
                .user_agent(concat!("Endurance-Albion-Companion/", env!("CARGO_PKG_VERSION")))
                .connect_timeout(std::time::Duration::from_secs(4))
                .timeout(std::time::Duration::from_secs(4))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                window.with_webview(|webview| {
                    use gtk::gdk::EventType;
                    use gtk::prelude::WidgetExt;
                    let view = webview.inner();
                    view.set_hexpand(true);
                    view.set_vexpand(true);
                    // Repaint the full allocation after a configure during page load.
                    view.connect_size_allocate(|view, _| view.queue_draw());
                    view.connect_event_after(|_, event| {
                        if matches!(event.event_type(), EventType::ButtonRelease | EventType::KeyPress | EventType::TouchEnd) {
                            LAST_INPUT.with(|last| last.set(Some((std::time::Instant::now(), event.time()))));
                        }
                    });
                })?;
                let _ = window.set_icon(tauri::include_image!("icons/128x128@2x.png"));
            }
            app.manage(AppState {
                db,
                aodp,
                battles: BattlesClient::new(),
                catalog,
                recipes,
                killboard: KillboardClient::new(),
                news: AlbionNewsClient::new(),
                capture,
                config_revision: tokio::sync::Mutex::new(0),
                temporary_storage,
                lan_qr,
                public_http,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap_app,
            save_app_config,
            cmd_logout_region,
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
            cmd_browse_market_catalog,
            cmd_lookup_catalog_item,
            cmd_get_market_catalog_status,
            cmd_ensure_market_catalog,
            cmd_fetch_market_prices,
            cmd_fetch_crafting_prices,
            cmd_fetch_catalog_slice_prices,
            cmd_get_crafting_recipe,
            cmd_ensure_crafting_recipes,
            cmd_calculate_crafting_profit,
            cmd_fetch_market_history,
            cmd_get_cache_stats,
            cmd_clear_price_cache,
            cmd_search_killboard_guilds,
            cmd_search_killboard_players,
            cmd_weapon_history,
            cmd_sync_player_profile,
            cmd_fetch_killboard_guild_members,
            cmd_fetch_cta_regears,
            cmd_import_regears_json,
            cmd_list_regear_reviews,
            cmd_update_regear_review,
            cmd_list_marketplace_listings,
            cmd_create_marketplace_listing,
            cmd_delete_marketplace_listing,
            cmd_add_marketplace_comment,
            cmd_delete_marketplace_comment,
            cmd_get_live_session_state,
            cmd_get_combat_loot_live_state,
            cmd_get_zvz_state,
            cmd_update_zvz,
            cmd_sync_zvz_roster,
            cmd_get_listener_status,
            cmd_list_network_adapters,
            cmd_get_capture_diagnostic,
            cmd_configure_live_capture,
            cmd_authorize_live_capture,
            cmd_reset_live_session,
            cmd_adopt_detected_capture,
            cmd_get_audit_sprite,
            cmd_save_audit_card,
            economy::receipt::cmd_preview_receipt,
            economy::receipt::cmd_export_receipt,
            cmd_get_farming_month,
            cmd_get_farming_summary,
            cmd_list_verified_local_players,
            cmd_reload_capture_opcodes,
            cmd_get_lan_qr_status,
            cmd_start_lan_qr,
            cmd_stop_lan_qr,
            cmd_update_lan_qr_prefs,
            cmd_fetch_albion_news,
            cmd_fetch_news_article_body,
            cmd_translate_news_text,
            cmd_fetch_server_status,
            cmd_fetch_battles,
            cmd_fetch_battle_detail,
            cmd_fetch_battle_notable_kills,
            cmd_session_kill_fame,
            cmd_fetch_kill_detail,
            cmd_fetch_supporters,
            cmd_open_external_url,
            cmd_check_app_update,
            cmd_download_app_update,
        ])
        .build(tauri::generate_context!())
    {
        Ok(app) => app.run(|handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = handle.try_state::<AppState>() {
                    state.capture.stop_worker();
                    state.db.close_on_exit();
                }
            }
        }),
        Err(err) => {
            eprintln!("Error al iniciar Endurance: {err}");
        }
    }
}
