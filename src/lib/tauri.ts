import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityProfile,
  AddMarketplaceCommentPayload,
  AlbionServer,
  AppConfig,
  AuditExportResponse,
  AuditInput,
  AuditReport,
  AuditSessionRecord,
  BootstrapPayload,
  CacheStats,
  CatalogItem,
  CatalogStatus,
  ChestParseResult,
  ChestTimeFilter,
  CreateMarketplaceListingPayload,
  ExternalLootParseResult,
  GuildMemberEntry,
  GuildProfile,
  GuildSearchHit,
  Language,
  MarketHistoryResponse,
  MarketplaceCommentRecord,
  MarketplaceListingRecord,
  MarketQueryResponse,
  PingSplitRecord,
  PlayerProfileSnapshot,
  PlayerSearchHit,
  RegearFetchResponse,
  RegearReviewRecord,
  SavePingSplitPayload,
  SplitComputationResponse,
  SplitDbRecord,
  SplitInput,
} from "../types/pandora";

export const api = {
  bootstrapApp: () => invoke<BootstrapPayload>("bootstrap_app"),

  saveAppConfig: (config: AppConfig) =>
    invoke<AppConfig>("save_app_config", { config }),

  logoutRegion: (server: AlbionServer) =>
    invoke<AppConfig>("cmd_logout_region", { server }),

  saveGuildProfile: (profile: GuildProfile, setActive: boolean) =>
    invoke<GuildProfile>("save_guild_profile", { profile, setActive }),

  setActiveGuildProfile: (profileId: string) =>
    invoke<GuildProfile>("set_active_guild_profile", { profileId }),

  exportGuildProfileJson: (profile: GuildProfile) =>
    invoke<string>("export_guild_profile_json", { profile }),

  importGuildProfileJson: (rawJson: string, setActive: boolean) =>
    invoke<GuildProfile>("import_guild_profile_json", { rawJson, setActive }),

  parseChestLog: (raw: string, timeFilter?: ChestTimeFilter | null) =>
    invoke<ChestParseResult>("cmd_parse_chest_log", {
      raw,
      timeFilter: timeFilter ?? null,
    }),

  parseExternalLootLog: (raw: string, callerSource: string) =>
    invoke<ExternalLootParseResult>("cmd_parse_external_loot_log", {
      raw,
      callerSource,
    }),

  parseGuildMembers: (raw: string) =>
    invoke<GuildMemberEntry[]>("cmd_parse_guild_members", { raw }),

  runAudit: (input: AuditInput) =>
    invoke<AuditReport>("cmd_run_audit", { input }),

  exportAudit: (report: AuditReport, title: string, language: Language) =>
    invoke<AuditExportResponse>("cmd_export_audit", { report, title, language }),

  saveAuditSession: (payload: {
    title: string;
    activity_type: string;
    raw_chest_logs: string;
    raw_loot_logs: string;
    report: AuditReport;
  }) => invoke<AuditSessionRecord>("cmd_save_audit_session", { payload }),

  listAuditSessions: (limit = 20) =>
    invoke<AuditSessionRecord[]>("cmd_list_audit_sessions", { limit }),

  calculateSplit: (
    input: SplitInput,
    language: Language,
    saveToHistory: boolean,
  ) =>
    invoke<SplitComputationResponse>("cmd_calculate_split", {
      input,
      language,
      saveToHistory,
    }),

  listSplitRecords: (limit = 15) =>
    invoke<SplitDbRecord[]>("cmd_list_split_records", { limit }),

  deleteSplitRecord: (id: string) =>
    invoke<boolean>("cmd_delete_split_record", { id }),

  savePingSplit: (payload: SavePingSplitPayload) =>
    invoke<PingSplitRecord>("cmd_save_ping_split", { payload }),

  listPingSplits: (activityType?: ActivityProfile | null, limit = 100) =>
    invoke<PingSplitRecord[]>("cmd_list_ping_splits", {
      activityType: activityType ?? null,
      limit,
    }),

  deletePingSplit: (id: string) =>
    invoke<boolean>("cmd_delete_ping_split", { id }),

  searchMarketCatalog: (
    query: string,
    tier: number | null = null,
    limit = 25,
  ) => invoke<CatalogItem[]>("cmd_search_market_catalog", { query, tier, limit }),

  getMarketCatalogStatus: () =>
    invoke<CatalogStatus>("cmd_get_market_catalog_status"),

  ensureMarketCatalog: (forceRefresh = false) =>
    invoke<CatalogStatus>("cmd_ensure_market_catalog", { forceRefresh }),

  fetchMarketPrices: (payload: {
    server: AlbionServer;
    item_ids: string[];
    locations: string[];
    quality: number;
    force_refresh: boolean;
    cache_only?: boolean;
  }) => invoke<MarketQueryResponse>("cmd_fetch_market_prices", { payload }),

  fetchMarketHistory: (payload: {
    server: AlbionServer;
    item_id: string;
    locations: string[];
    quality: number;
    days: number;
  }) => invoke<MarketHistoryResponse>("cmd_fetch_market_history", { payload }),

  getCacheStats: () => invoke<CacheStats>("cmd_get_cache_stats"),

  clearPriceCache: () => invoke<number>("cmd_clear_price_cache"),

  searchKillboardGuilds: (server: AlbionServer, query: string) =>
    invoke<GuildSearchHit[]>("cmd_search_killboard_guilds", { server, query }),

  searchKillboardPlayers: (server: AlbionServer, query: string) =>
    invoke<PlayerSearchHit[]>("cmd_search_killboard_players", {
      server,
      query,
    }),

  syncPlayerProfile: (
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
  ) =>
    invoke<PlayerProfileSnapshot>("cmd_sync_player_profile", {
      server,
      nick,
      playerId: playerId ?? null,
    }),

  fetchKillboardGuildMembers: (server: AlbionServer, guildId: string) =>
    invoke<string[]>("cmd_fetch_killboard_guild_members", { server, guildId }),

  fetchCtaRegears: (payload: {
    server: AlbionServer;
    guild_id: string | null;
    guild_name: string | null;
    start_utc: string | null;
    end_utc: string | null;
    assist_threshold: number;
  }) => invoke<RegearFetchResponse>("cmd_fetch_cta_regears", { payload }),

  importRegearsJson: (payload: {
    server: AlbionServer;
    raw_json: string;
    guild_id: string | null;
    guild_name: string | null;
    start_utc: string | null;
    end_utc: string | null;
    assist_threshold: number;
  }) => invoke<RegearFetchResponse>("cmd_import_regears_json", { payload }),

  listRegearReviews: (server?: AlbionServer, limit = 200) =>
    invoke<RegearReviewRecord[]>("cmd_list_regear_reviews", { server, limit }),

  updateRegearReview: (payload: {
    kill_event_id: number;
    status: string;
    reviewer_notes: string;
    estimated_regear_silver: number;
  }) => invoke<boolean>("cmd_update_regear_review", { payload }),

  listMarketplaceListings: (server?: AlbionServer) =>
    invoke<MarketplaceListingRecord[]>("cmd_list_marketplace_listings", {
      server: server ?? null,
    }),

  createMarketplaceListing: (payload: CreateMarketplaceListingPayload) =>
    invoke<MarketplaceListingRecord>("cmd_create_marketplace_listing", {
      payload,
    }),

  deleteMarketplaceListing: (id: string) =>
    invoke<boolean>("cmd_delete_marketplace_listing", { id }),

  addMarketplaceComment: (payload: AddMarketplaceCommentPayload) =>
    invoke<MarketplaceCommentRecord>("cmd_add_marketplace_comment", {
      payload,
    }),

  deleteMarketplaceComment: (id: string) =>
    invoke<boolean>("cmd_delete_marketplace_comment", { id }),
};

export function downloadTextFile(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
