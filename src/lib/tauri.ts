import { createPriceCache, DEFAULT_PRICE_TTL_MS, marketRequestKey, normalizeMarketRequest, publishLootPrices, type MarketRequest } from "./aodpCache.ts";
import { reconcileChest } from "./chestMatch.ts";
import { depositLog } from "./chestLog.ts";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type {
    ActivityProfile,
    AddMarketplaceCommentPayload,
    AlbionNewsResponse,
    AlbionServer,
    AllServersStatusResponse,
    AppConfig,
    AuditExportResponse,
    AuditInput,
    AuditReport,
    AuditSessionRecord,
    BattleDetail,
    BattleKillDetail,
    BattleListResponse,
    BattleNotableKillsResponse,
    BattlePage,
    BattleScope,
    BootstrapPayload,
    CacheStats,
    CatalogBrowseResponse,
    CatalogItem,
    CatalogSlicePricesResponse,
    CatalogStatus,
    ChestParseResult,
    ChestTimeFilter,
    CombatLootLiveUpdate,
    CraftingProfitInput,
    CraftingProfitReport,
    CraftingRecipe,
    CreateMarketplaceListingPayload,
    ExternalLootParseResult,
    FarmingMonth,
    FarmingRange,
    FarmingSummary,
    GuildMemberEntry,
    GuildProfile,
    GuildSearchHit,
    Language,
    LanQrStatus,
    ListenerStatusPayload,
    MarketBrowseBranch,
    MarketHistoryResponse,
    MarketplaceCommentRecord,
    MarketplaceListingRecord,
    MarketQueryResponse,
    ItemMarketComparison,
    MobileViewMode,
    NetworkAdapterInfo,
    NewsArticleBodyResult,
    PermissionDiagnostic,
    PingSplitRecord,
    PlayerProfileSnapshot,
    PlayerSearchHit,
    RecipeCatalogStatus,
    SavePingSplitPayload,
    SplitComputationResponse,
    SplitDbRecord,
    SplitInput,
    TranslateNewsResult,
    VerifiedLocalPlayer,
    ZvzControls,
    ZvzSnapshot,
} from "../types/endurance";
import type { LiveSessionState } from "./session";
import type { HistoricalWeapon } from "./weapons";
import { invokeWeb, isTauriRuntime } from "./webAdapter.ts";

export interface AppUpdateAsset {
    name: string;
    url: string;
    size?: number | null;
    platform: "windows" | "linux" | "macos" | string;
}

export interface AppUpdate {
    version: string;
    tag?: string;
    url: string;
    highlights: string[];
    published_at?: string | null;
    asset?: AppUpdateAsset | null;
}

export interface AppUpdateDownloadProgress {
    downloaded: number;
    total: number | null;
    percent: number | null;
    stage: "downloading" | "done" | string;
}

export interface AppUpdateDownloadResult {
    filename: string;
    folder: "downloads" | "desktop" | "home" | string;
    bytes: number;
}

export function invokeRuntime<T>(command: string, args?: unknown): Promise<T> {
    if (isTauriRuntime()) return tauriInvoke<T>(command, args as Record<string, unknown> | undefined);
    return invokeWeb<T>(command, (args ?? {}) as Record<string, any>);
}

function invoke<T>(command: string, args?: unknown): Promise<T> {
    return invokeRuntime<T>(command, args);
}

const desktopPrices = createPriceCache<ItemMarketComparison | undefined>();
let priceTtl = DEFAULT_PRICE_TTL_MS;

export function configurePriceCache(ttlSeconds: number) {
    if (Number.isFinite(ttlSeconds) && ttlSeconds >= 0) priceTtl = ttlSeconds * 1000;
}

async function fetchPrices(command: string, request: MarketRequest) {
    const payload = normalizeMarketRequest(request);
    const load = (item_ids = payload.item_ids) => invoke<MarketQueryResponse>(command, { payload: { ...payload, item_ids } });
    if (!isTauriRuntime() || payload.cache_only || !payload.item_ids.length) {
        const data = await load();
        publishLootPrices(data);
        return data;
    }
    const missing: string[] = [];
    let batch: Promise<MarketQueryResponse> | undefined;
    let metadata: MarketQueryResponse | undefined;
    const items = await Promise.all(payload.item_ids.map(id => desktopPrices.get(
        command + marketRequestKey({ ...payload, item_ids: [id] }),
        async () => {
            missing.push(id);
            batch ??= Promise.resolve().then(() => load(missing)).then(result => {
                metadata = result;
                publishLootPrices(result);
                return result;
            });
            const result = await batch;
            return result.items.find(item => item.item_id.toUpperCase() === id);
        },
        priceTtl, payload.force_refresh,
        item => !metadata?.rate_limited && !metadata?.warning && !!item?.quotes.some(quote =>
            quote.sell_price_min > 0 || quote.buy_price_max > 0),
    )));
    return {
        server: payload.server,
        from_cache_only: true, fetched_live_count: 0, warning: null, rate_limited: false, cooldown_secs: 0,
        ...metadata,
        items: items.filter(item => item !== undefined),
    };
}

export const api = {
    checkAppUpdate: () => invoke<{ available: AppUpdate | null } | null>("cmd_check_app_update"),
    downloadAppUpdate: (tag: string, assetName: string) =>
        invoke<AppUpdateDownloadResult>("cmd_download_app_update", { tag, assetName }),
    bootstrapApp: () => invoke<BootstrapPayload>("bootstrap_app"),

    saveAppConfig: (config: AppConfig) => invoke<AppConfig>("save_app_config", { config }),

    logoutRegion: (server: AlbionServer) => invoke<AppConfig>("cmd_logout_region", { server }),

    saveGuildProfile: (profile: GuildProfile, setActive: boolean) =>
        invoke<GuildProfile>("save_guild_profile", { profile, setActive }),

    setActiveGuildProfile: (profileId: string) => invoke<GuildProfile>("set_active_guild_profile", { profileId }),

    exportGuildProfileJson: (profile: GuildProfile) => invoke<string>("export_guild_profile_json", { profile }),

    importGuildProfileJson: (rawJson: string, setActive: boolean) =>
        invoke<GuildProfile>("import_guild_profile_json", { rawJson, setActive }),

    parseChestLog: async (raw: string, timeFilter?: ChestTimeFilter | null) => {
        const log = depositLog(raw, isTauriRuntime());
        const result = await invoke<ChestParseResult>("cmd_parse_chest_log", {
            raw: log.raw,
            timeFilter: timeFilter ?? null,
        });
        return { ...result, warnings: [...log.warnings, ...result.warnings] };
    },

    parseExternalLootLog: (raw: string, callerSource: string) =>
        invoke<ExternalLootParseResult>("cmd_parse_external_loot_log", {
            raw,
            callerSource,
        }),

    parseGuildMembers: (raw: string) => invoke<GuildMemberEntry[]>("cmd_parse_guild_members", { raw }),

    runAudit: async (input: AuditInput) => {
        if (!isTauriRuntime()) return invokeWeb<AuditReport>("cmd_run_audit", { input });
        const events = input.caller_batches.flatMap(batch => batch.events);
        const { allocated, matched } = reconcileChest(events, input.chest_entries, input.tolerance_secs);
        const report = await invoke<AuditReport>("cmd_run_audit", { input: { ...input, chest_entries: allocated } });
        return { ...report, matched };
    },

    exportAudit: (report: AuditReport, title: string, language: Language) =>
        invoke<AuditExportResponse>("cmd_export_audit", { report, title, language }),

    saveAuditSession: (payload: {
        title: string;
        activity_type: string;
        raw_chest_logs: string;
        raw_loot_logs: string;
        report: AuditReport;
    }) => invoke<AuditSessionRecord>("cmd_save_audit_session", { payload }),

    listAuditSessions: (limit = 20) => invoke<AuditSessionRecord[]>("cmd_list_audit_sessions", { limit }),

    calculateSplit: (input: SplitInput, language: Language, saveToHistory: boolean) =>
        invoke<SplitComputationResponse>("cmd_calculate_split", {
            input,
            language,
            saveToHistory,
        }),

    listSplitRecords: (limit = 15) => invoke<SplitDbRecord[]>("cmd_list_split_records", { limit }),

    deleteSplitRecord: (id: string) => invoke<boolean>("cmd_delete_split_record", { id }),

    savePingSplit: (payload: SavePingSplitPayload) => invoke<PingSplitRecord>("cmd_save_ping_split", { payload }),

    listPingSplits: (activityType?: ActivityProfile | null, limit = 100) =>
        invoke<PingSplitRecord[]>("cmd_list_ping_splits", {
            activityType: activityType ?? null,
            limit,
        }),

    deletePingSplit: (id: string) => invoke<boolean>("cmd_delete_ping_split", { id }),

    searchMarketCatalog: (query: string, tier: number | null = null, limit = 25) =>
        invoke<CatalogItem[]>("cmd_search_market_catalog", { query, tier, limit }),

    browseMarketCatalog: (payload: {
        branch: MarketBrowseBranch;
        sub_filter?: string | null;
        slot_filter?: string | null;
        tier?: number | null;
        offset?: number;
        limit?: number;
    }) => invoke<CatalogBrowseResponse>("cmd_browse_market_catalog", { payload }),

    lookupCatalogItem: (itemId: string) => invoke<CatalogItem | null>("cmd_lookup_catalog_item", { itemId }),

    getMarketCatalogStatus: () => invoke<CatalogStatus>("cmd_get_market_catalog_status"),

    ensureMarketCatalog: (forceRefresh = false) => invoke<CatalogStatus>("cmd_ensure_market_catalog", { forceRefresh }),

    fetchMarketPrices: (payload: MarketRequest) => fetchPrices("cmd_fetch_market_prices", payload),

    fetchCraftingPrices: (payload: MarketRequest) => fetchPrices("cmd_fetch_crafting_prices", payload),

    fetchCatalogSlicePrices: (payload: {
        server: AlbionServer;
        item_ids: string[];
        quality?: number;
        cache_only?: boolean;
    }) =>
        invoke<CatalogSlicePricesResponse>("cmd_fetch_catalog_slice_prices", {
            payload,
        }),

    getCraftingRecipe: (itemId: string, enchantment?: number | null) =>
        invoke<CraftingRecipe | null>("cmd_get_crafting_recipe", {
            itemId,
            enchantment: enchantment ?? null,
        }),

    ensureCraftingRecipes: (forceRefresh = false) =>
        invoke<RecipeCatalogStatus>("cmd_ensure_crafting_recipes", { forceRefresh }),

    calculateCraftingProfit: (input: CraftingProfitInput) =>
        invoke<CraftingProfitReport>("cmd_calculate_crafting_profit", { input }),

    fetchMarketHistory: (payload: {
        server: AlbionServer;
        item_id: string;
        locations: string[];
        quality: number;
        days: number;
        time_scale?: 1 | 6 | 24;
    }) => invoke<MarketHistoryResponse>("cmd_fetch_market_history", { payload }),

    getCacheStats: () => invoke<CacheStats>("cmd_get_cache_stats"),

    clearPriceCache: async () => {
        const cleared = await invoke<number>("cmd_clear_price_cache");
        desktopPrices.clear();
        return cleared;
    },

    searchKillboardGuilds: (server: AlbionServer, query: string) =>
        invoke<GuildSearchHit[]>("cmd_search_killboard_guilds", { server, query }),

    searchKillboardPlayers: (server: AlbionServer, query: string) =>
        invoke<PlayerSearchHit[]>("cmd_search_killboard_players", {
            server,
            query,
        }),

    weaponHistory: (server: AlbionServer, nick: string, eventIds: number[]) =>
        invoke<HistoricalWeapon[] | null>("cmd_weapon_history", { server, nick, eventIds }),

    syncPlayerProfile: (server: AlbionServer, nick: string, playerId?: string | null) =>
        invoke<PlayerProfileSnapshot>("cmd_sync_player_profile", {
            server,
            nick,
            playerId: playerId ?? null,
        }),

    fetchKillboardGuildMembers: (server: AlbionServer, guildId: string) =>
        invoke<string[]>("cmd_fetch_killboard_guild_members", { server, guildId }),

    listMarketplaceListings: (server?: AlbionServer) =>
        invoke<MarketplaceListingRecord[]>("cmd_list_marketplace_listings", {
            server: server ?? null,
        }),

    createMarketplaceListing: (payload: CreateMarketplaceListingPayload) =>
        invoke<MarketplaceListingRecord>("cmd_create_marketplace_listing", {
            payload,
        }),

    deleteMarketplaceListing: (id: string) => invoke<boolean>("cmd_delete_marketplace_listing", { id }),

    addMarketplaceComment: (payload: AddMarketplaceCommentPayload) =>
        invoke<MarketplaceCommentRecord>("cmd_add_marketplace_comment", {
            payload,
        }),

    deleteMarketplaceComment: (id: string) => invoke<boolean>("cmd_delete_marketplace_comment", { id }),

    getLiveSessionState: () => invoke<Partial<LiveSessionState>>("cmd_get_live_session_state"),

    getCombatLootLiveState: () => invoke<CombatLootLiveUpdate>("cmd_get_combat_loot_live_state"),

    getZvzState: (sessionId: string | null, revision: number | null) =>
        invoke<ZvzSnapshot | null>("cmd_get_zvz_state", { sessionId, revision }),
    updateZvz: (controls: ZvzControls) => invoke<ZvzSnapshot>("cmd_update_zvz", { controls }),
    syncZvzRoster: () => invoke<void>("cmd_sync_zvz_roster"),

    getListenerStatus: () => invoke<ListenerStatusPayload>("cmd_get_listener_status"),

    listNetworkAdapters: () => invoke<NetworkAdapterInfo[]>("cmd_list_network_adapters"),

    getCaptureDiagnostic: () => invoke<PermissionDiagnostic>("cmd_get_capture_diagnostic"),

    configureLiveCapture: (payload: { enabled: boolean; adapter_id: string | null; debug_log_enabled: boolean }) =>
        invoke<ListenerStatusPayload>("cmd_configure_live_capture", { payload }),

    authorizeLiveCapture: () => invoke<ListenerStatusPayload>("cmd_authorize_live_capture"),

    resetLiveSession: () =>
        invoke<{
            session: Partial<LiveSessionState>;
            combat_loot: CombatLootLiveUpdate;
            listener_status: ListenerStatusPayload;
        }>("cmd_reset_live_session"),

    adoptDetectedCapture: () =>
        invoke<{
            session: Partial<LiveSessionState>;
            combat_loot: CombatLootLiveUpdate;
            listener_status: ListenerStatusPayload;
        }>("cmd_adopt_detected_capture"),

    getAuditSprite: (itemId: string, quality: number) =>
        invoke<ArrayBuffer>("cmd_get_audit_sprite", { itemId, quality }),

    saveAuditCard: (png: ArrayBuffer) => invoke<string>("cmd_save_audit_card", png),

    getFarmingMonth: (server: AlbionServer, playerName: string, month: string) =>
        invoke<FarmingMonth>("cmd_get_farming_month", { server, playerName, month }),

    getFarmingSummary: (server: AlbionServer, playerName: string, range: FarmingRange) =>
        invoke<FarmingSummary>("cmd_get_farming_summary", {
            server,
            playerName,
            range,
        }),

    listVerifiedLocalPlayers: () => invoke<VerifiedLocalPlayer[]>("cmd_list_verified_local_players"),

    reloadCaptureOpcodes: () => invoke<string>("cmd_reload_capture_opcodes"),

    getLanQrStatus: () => invoke<LanQrStatus>("cmd_get_lan_qr_status"),

    startLanQr: (language?: Language) => invoke<LanQrStatus>("cmd_start_lan_qr", { language: language ?? null }),

    stopLanQr: () => invoke<LanQrStatus>("cmd_stop_lan_qr"),

    updateLanQrPrefs: (viewMode: MobileViewMode, keepScreenAwake: boolean) =>
        invoke<LanQrStatus>("cmd_update_lan_qr_prefs", {
            viewMode,
            keepScreenAwake,
        }),

    fetchAlbionNews: (language?: Language, forceRefresh = false, limit = 25) =>
        invoke<AlbionNewsResponse>("cmd_fetch_albion_news", {
            language: language ?? null,
            forceRefresh,
            limit,
        }),

    fetchNewsArticleBody: (url: string, title: string) =>
        invoke<NewsArticleBodyResult>("cmd_fetch_news_article_body", {
            url,
            title,
        }),

    translateNewsText: (cacheKey: string, texts: string[], targetLang: Language = "es") =>
        invoke<TranslateNewsResult>("cmd_translate_news_text", {
            payload: {
                cache_key: cacheKey,
                texts,
                target_lang: targetLang,
            },
        }),

    fetchServerStatus: (forceRefresh = false) =>
        invoke<AllServersStatusResponse>("cmd_fetch_server_status", {
            forceRefresh,
        }),

    fetchBattles: (
        server: AlbionServer,
        scope: BattleScope,
        guildId?: string | null,
        query?: string | null,
        forceRefresh = false,
        page: BattlePage | null = null,
    ) =>
        invoke<BattleListResponse>("cmd_fetch_battles", {
            page,
            forceRefresh,
            server,
            scope,
            guildId: guildId ?? null,
            query: query ?? null,
        }),

    fetchBattleDetail: (server: AlbionServer, battleId: number) =>
        invoke<BattleDetail>("cmd_fetch_battle_detail", {
            server,
            battleId,
        }),

    sessionKillFame: (server: AlbionServer, id: string, guild: boolean, since: number) =>
        invoke<Record<string, number>>("cmd_session_kill_fame", { server, id, guild, since }),

    fetchKillDetail: (server: AlbionServer, eventId: number) =>
        invoke<BattleKillDetail>("cmd_fetch_kill_detail", { server, eventId }),

    fetchBattleNotableKills: (server: AlbionServer, battleId: number) =>
        invoke<BattleNotableKillsResponse>("cmd_fetch_battle_notable_kills", {
            server,
            battleId,
        }),

    fetchSupporters: () => invoke<unknown>("cmd_fetch_supporters"),

    openExternalUrl: async (url: string): Promise<void> => {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
            throw new Error("Enlace HTTPS no válido");
        }
        const clean = parsed.href;
        const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
        if (!isTauri) {
            const link = document.createElement("a");
            link.href = clean;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.click();
            return;
        }
        // Never bypass a native validation failure by opening a second window.
        await invoke<void>("cmd_open_external_url", { url: clean });
    },
};

export function downloadTextFile(content: string, filename: string, mimeType: string): void {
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

let writingClipboard = false;
export async function copyToClipboard(text: string): Promise<boolean> {
    if (writingClipboard) return false;
    writingClipboard = true;
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    } finally {
        writingClipboard = false;
    }
}

export function exportFolderNotice(folder: string | boolean, es: boolean) {
    if (folder === "desktop") return es ? "PNG guardado en el Escritorio" : "PNG saved to Desktop";
    if (folder === "home") return es ? "PNG guardado en tu carpeta personal" : "PNG saved to your home folder";
    return "";
}
