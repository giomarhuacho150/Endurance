import { listen as tauriListen } from "@tauri-apps/api/event";
import type { AlbionServer, AppConfig, Language } from "../types/endurance";

export const DESKTOP_RELEASES_URL = "https://github.com/giomarhuacho150/Endurance/releases/latest";
export const WEB_CONFIG_KEY = "endurance.web.config.v1";
const REGION_SNAPSHOT_KEY = "endurance.web.snapshot.";
const GAMEINFO_SERVICE: Record<AlbionServer, string> = {
    americas: "gameinfo-americas",
    europe: "gameinfo-europe",
    asia: "gameinfo-asia",
};
const MARKET_SERVICE: Record<AlbionServer, string> = {
    americas: "market-americas",
    europe: "market-europe",
    asia: "market-asia",
};
const MARKET_CITIES = [
    "Caerleon",
    "Bridgewatch",
    "Fort Sterling",
    "Lymhurst",
    "Martlock",
    "Thetford",
    "Brecilien",
    "Black Market",
];

export function proxyUrl(service: string, path: string): string {
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    return `/api/proxy/${service}${cleanPath}`;
}

export function isTauriRuntime(): boolean {
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function readWebStorage(key: string): string | null {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}

export function writeWebStorage(key: string, value: string): boolean {
    try {
        window.localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

export function desktopOnlyError(feature: string): Error {
    return new Error(`${feature} está disponible en la app de escritorio.`);
}

export function unavailableInWeb<T>(feature: string): Promise<T> {
    return Promise.reject(desktopOnlyError(feature));
}

export async function listenInRuntime<T>(eventName: string, receive: (payload: T) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return tauriListen<T>(eventName, event => receive(event.payload));
}

type WebArgs = Record<string, any>;

function defaultConfig(): AppConfig {
    return {
        language: "es",
        active_server: "americas",
        active_profile_id: null,
        price_cache_ttl_secs: 900,
        cta_min_assists: 5,
        dedupe_window_secs: 5,
        player_name: null,
        player_id: null,
        player_main_weapon: null,
        player_avatar: null,
        player_avatars: {},
        player_avatar_frames: {},
        region_sessions: {},
        live_capture_enabled: false,
        capture_adapter: null,
        capture_debug_log: false,
    };
}

function readConfig(): AppConfig {
    try {
        const raw = readWebStorage(WEB_CONFIG_KEY);
        if (!raw) return defaultConfig();
        const saved = JSON.parse(raw) as Partial<AppConfig>;
        return {
            ...defaultConfig(),
            ...saved,
            language: saved.language === "en" ? "en" : "es",
            active_server: isAlbionServer(saved.active_server) ? saved.active_server : "americas",
            region_sessions: saved.region_sessions ?? {},
        };
    } catch {
        return defaultConfig();
    }
}

function isAlbionServer(value: unknown): value is AlbionServer {
    return value === "americas" || value === "europe" || value === "asia";
}

const WEB_CATALOG = [
    ["MAIN_SWORD", "Broadsword", "Espada", "weapons"],
    ["2H_CLAYMORE", "Claymore", "Claymore", "weapons"],
    ["2H_AXE", "Greataxe", "Hacha de batalla", "weapons"],
    ["2H_BOW", "Warbow", "Arco de guerra", "weapons"],
    ["2H_CROSSBOW", "Heavy Crossbow", "Ballesta pesada", "weapons"],
    ["2H_FIRESTAFF", "Fire Staff", "Bastón de fuego", "weapons"],
    ["2H_HOLYSTAFF", "Great Holy Staff", "Gran bastón sagrado", "weapons"],
    ["2H_NATURESTAFF", "Great Nature Staff", "Gran bastón de naturaleza", "weapons"],
    ["2H_CURSEDSTAFF", "Great Cursed Staff", "Gran bastón maldito", "weapons"],
    ["ARMOR_CLOTH_SET1", "Scholar Robe", "Túnica de erudito", "armor"],
    ["HEAD_CLOTH_SET1", "Scholar Cowl", "Capucha de erudito", "armor"],
    ["SHOES_CLOTH_SET1", "Scholar Sandals", "Sandalias de erudito", "armor"],
    ["ARMOR_LEATHER_SET1", "Assassin Jacket", "Chaqueta de asesino", "armor"],
    ["ARMOR_PLATE_SET1", "Soldier Armor", "Armadura de soldado", "armor"],
    ["CAPE", "Cape", "Capa", "accessories"],
    ["BAG", "Bag", "Bolsa", "accessories"],
    ["MOUNT_HORSE", "Horse", "Caballo", "mounts"],
    ["ORE", "Ore", "Mineral", "resources"],
    ["WOOD", "Wood", "Madera", "resources"],
    ["HIDE", "Hide", "Piel", "resources"],
    ["FIBER", "Fiber", "Fibra", "resources"],
    ["ROCK", "Rock", "Roca", "resources"],
    ["MEAL_STEW", "Beef Stew", "Estofado de ternera", "consumables_tools"],
    ["POTION_HEAL", "Healing Potion", "Poción de curación", "consumables_tools"],
] as const;

function webCatalogItems() {
    return [4, 5, 6, 7, 8].flatMap(tier =>
        WEB_CATALOG.map(([suffix, nameEn, nameEs, category]) => ({
            item_id: `T${tier}_${suffix}`,
            name_en: `${nameEn} (${tier})`,
            name_es: `${nameEs} (${tier})`,
            category,
            tier,
            supports_quality: category !== "resources",
            supports_enchantment: category !== "resources",
            max_enchantment: category === "resources" ? 1 : 4,
        })),
    );
}

function findWebCatalogItem(itemId: string) {
    return webCatalogItems().find(item => item.item_id.toLowerCase() === itemId.toLowerCase());
}

function persistConfig(config: AppConfig): AppConfig {
    writeWebStorage(WEB_CONFIG_KEY, JSON.stringify(config));
    return config;
}

function defaultGuildProfile(config: AppConfig) {
    return {
        schema_version: 1,
        id: "web-profile",
        name: "Perfil web",
        guild_id: null,
        alliance_tag: null,
        server: config.active_server,
        language: config.language,
        economy: {
            default_activity: "world_boss",
            default_guild_tax_bps: 0,
            tab_discount_bps: 0,
            default_scout_fixed_pay: 0,
            default_fine_destination: "guild_fund",
            presets: [],
        },
        regear: { cta_min_assists: config.cta_min_assists, min_item_power: 0, role_allowances: {} },
        members: [],
        updated_at: new Date().toISOString(),
    };
}

async function fetchJson<T>(service: string, path: string): Promise<T> {
    const upstreamPath = service.startsWith("gameinfo-") ? `/api/gameinfo${path}` : path;
    const response = await fetch(proxyUrl(service, upstreamPath), { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Datos remotos no disponibles (${response.status}).`);
    return response.json() as Promise<T>;
}

function asNumber(value: unknown): number {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function asText(value: unknown): string {
    return typeof value === "string" ? value : "";
}

function cleanNewsText(value: unknown): string {
    return asText(value)
        .replace(/\[img\][\s\S]*?\[\/img\]/gi, " ")
        .replace(/<br\s*\/?>|<\/?(?:p|div|li|h[1-6])\b[^>]*>/gi, " ")
        .replace(/<[^>]*>/g, "")
        .replace(/\[(?:\/?[a-z][^\]]*|\*)\]/gi, " ")
        .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
            const named: Record<string, string> = {
                amp: "&",
                lt: "<",
                gt: ">",
                quot: '"',
                apos: "'",
                nbsp: " ",
            };
            if (code[0] !== "#") return named[code.toLowerCase()] ?? entity;
            const point =
                code[1]?.toLowerCase() === "x"
                    ? Number.parseInt(code.slice(2), 16)
                    : Number.parseInt(code.slice(1), 10);
            return Number.isFinite(point) ? String.fromCodePoint(point) : entity;
        })
        .replace(/\s+/g, " ")
        .trim();
}

function newsImage(item: any): string | null {
    const explicit = asText(item.image ?? item.image_url).trim();
    const content = `${asText(item.contents)} ${asText(item.summary)}`;
    const match = content.match(
        /\[img\]\s*([\s\S]*?)\s*\[\/img\]|<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/i,
    );
    const embedded = match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4] ?? "";
    const image = explicit || embedded.trim();
    if (!image) return null;
    return image.startsWith("//") ? `https:${image}` : image;
}

function marketResponse(server: AlbionServer, ids: string[], rows: any[], quality: number) {
    const now = Date.now();
    return {
        server,
        items: ids.map(itemId => {
            const quotes = rows
                .filter(row => String(row.item_id).toLowerCase() === itemId.toLowerCase())
                .map(row => {
                    const sell = asNumber(row.sell_price_min);
                    const buy = asNumber(row.buy_price_max);
                    const sellDate = asText(row.sell_price_min_date);
                    const buyDate = asText(row.buy_price_max_date);
                    const stale = (date: string) => !date || now - Date.parse(date) > 86_400_000;
                    return {
                        city: asText(row.city ?? row.location),
                        quality: asNumber(row.quality),
                        sell_quality: asNumber(row.quality),
                        buy_quality: asNumber(row.quality),
                        sell_price_min: sell,
                        sell_price_min_date: sellDate,
                        buy_price_max: buy,
                        buy_price_max_date: buyDate,
                        fetched_at: now,
                        is_stale: stale(sellDate) && stale(buyDate),
                        sell_stale: stale(sellDate),
                        buy_stale: stale(buyDate),
                    };
                });
            const validAsks = quotes.filter(quote => quote.sell_price_min > 0 && !quote.sell_stale);
            const validBids = quotes.filter(quote => quote.buy_price_max > 0 && !quote.buy_stale);
            const cheapest = validAsks.sort((a, b) => a.sell_price_min - b.sell_price_min)[0];
            const highest = validBids.sort((a, b) => b.buy_price_max - a.buy_price_max)[0];
            const blackMarket = quotes.find(quote => quote.city === "Black Market");
            return {
                item_id: itemId,
                display_name_en: findWebCatalogItem(itemId)?.name_en ?? itemId,
                display_name_es: findWebCatalogItem(itemId)?.name_es ?? itemId,
                quality,
                supports_quality: true,
                supports_enchantment: true,
                quotes,
                cheapest_sell_city: cheapest?.city ?? null,
                cheapest_sell_price: cheapest?.sell_price_min ?? 0,
                highest_buy_city: highest?.city ?? null,
                highest_buy_price: highest?.buy_price_max ?? 0,
                black_market_buy_price: blackMarket?.buy_price_max ?? 0,
                black_market_buy_quality: blackMarket?.quality ?? null,
                black_market_sell_price: blackMarket?.sell_price_min ?? 0,
                arbitrage_profit_silver: 0,
                resale: null,
                premium_resale: null,
            };
        }),
        from_cache_only: false,
        fetched_live_count: rows.length,
        warning: rows.length ? null : "Sin cotizaciones recientes en este servidor",
        rate_limited: false,
        cooldown_secs: 0,
    };
}

async function fetchMarket(args: WebArgs) {
    const payload = args.payload ?? {};
    const server: AlbionServer = isAlbionServer(payload.server) ? payload.server : "americas";
    const ids = Array.isArray(payload.item_ids) ? payload.item_ids.slice(0, 20) : [];
    if (!ids.length) return marketResponse(server, [], [], payload.quality ?? 1);
    const requestedLocations = Array.isArray(payload.locations) ? payload.locations : [];
    const locations = (requestedLocations.length ? requestedLocations : MARKET_CITIES).join(",");
    const qualities = payload.quality > 0 ? `&qualities=${encodeURIComponent(String(payload.quality))}` : "";
    const path = `/api/v2/stats/prices/${ids.map(encodeURIComponent).join(",")}.json?locations=${encodeURIComponent(locations)}${qualities}`;
    const rows = await fetchJson<any[]>(MARKET_SERVICE[server], path);
    return marketResponse(server, ids, rows, payload.quality ?? 1);
}

function normalizeNewsItem(item: any, source: string) {
    return {
        id: asText(item.gid ?? item.id ?? item.url),
        title: cleanNewsText(item.title),
        summary: cleanNewsText(item.contents ?? item.summary),
        url: asText(item.url),
        image_url: newsImage(item),
        category: "",
        source,
        published_at_utc: item.date
            ? new Date(asNumber(item.date) * 1000).toISOString()
            : asText(item.published_at_utc),
        body_blocks: [],
    };
}

async function fetchNews(language: Language, limit: number) {
    const htmlResponse = await fetch(proxyUrl("official-news", `/${language}/news`), {
        headers: { Accept: "text/html" },
    });
    let items: ReturnType<typeof normalizeNewsItem>[] = [];
    if (htmlResponse.ok) {
        const html = await htmlResponse.text();
        if (typeof DOMParser !== "undefined") {
            const doc = new DOMParser().parseFromString(html, "text/html");
            const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>(`a[href*="/${language}/news/"]`));
            const seen = new Set<string>();
            items = anchors
                .flatMap(anchor => {
                    const url = new URL(anchor.getAttribute("href") ?? "", "https://albiononline.com").href;
                    const title = (anchor.textContent ?? "").trim();
                    if (!title || seen.has(url)) return [];
                    seen.add(url);
                    const article = anchor.closest("article, li, [class*=news]") ?? anchor.parentElement;
                    const image = article?.querySelector("img")?.getAttribute("src") ?? null;
                    return [
                        normalizeNewsItem(
                            { id: url, title, url, summary: article?.textContent?.trim() ?? "", image },
                            "albiononline.com",
                        ),
                    ];
                })
                .slice(0, limit);
        }
    }
    let source = "albiononline.com";
    if (!items.length) {
        const response = await fetchJson<any>(
            "steam-news",
            "/ISteamNews/GetNewsForApp/v2/?appid=761890&count=25&feeds=steam_community_announcements&maxlength=0&format=json",
        );
        items = (response?.appnews?.newsitems ?? [])
            .map((item: any) => normalizeNewsItem(item, "steam"))
            .slice(0, limit);
        source = "api.steampowered.com";
    }
    return { items, cached: false, is_fallback: false, fetched_at_utc: new Date().toISOString(), source_label: source };
}

export async function invokeWeb<T>(command: string, args: WebArgs = {}): Promise<T> {
    const config = readConfig();
    switch (command) {
        case "bootstrap_app": {
            const regionSnapshots: Record<string, unknown> = {};
            for (const server of ["americas", "europe", "asia"] as const) {
                try {
                    const raw = readWebStorage(`${REGION_SNAPSHOT_KEY}${server}`);
                    if (raw) regionSnapshots[server] = JSON.parse(raw);
                } catch {
                    /* Ignore malformed local snapshots. */
                }
            }
            const activeProfile = defaultGuildProfile(config);
            return {
                temporary_storage: false,
                config,
                active_profile: activeProfile,
                profiles: [activeProfile],
                default_presets: [],
                player_snapshot: regionSnapshots[config.active_server] ?? null,
                region_snapshots: regionSnapshots,
                verified_local_players: [],
            } as T;
        }
        case "save_app_config":
            return persistConfig(args.config ?? config) as T;
        case "cmd_logout_region": {
            const server = args.server as AlbionServer;
            const next = { ...config, region_sessions: { ...(config.region_sessions ?? {}) } };
            delete next.region_sessions[server];
            if (next.active_server === server)
                Object.assign(next, { player_name: null, player_id: null, player_main_weapon: null });
            writeWebStorage(`${REGION_SNAPSHOT_KEY}${server}`, "");
            return persistConfig(next) as T;
        }
        case "cmd_check_app_update":
            return { available: null } as T;
        case "cmd_sync_player_profile":
        case "cmd_search_killboard_players": {
            const server: AlbionServer = isAlbionServer(args.server) ? args.server : config.active_server;
            const query =
                command === "cmd_sync_player_profile" ? args.playerId || args.player_id || args.nick : args.query;
            if (command === "cmd_search_killboard_players") {
                const result = await fetchJson<any>(
                    GAMEINFO_SERVICE[server],
                    `/search?q=${encodeURIComponent(asText(query))}`,
                );
                return (result.players ?? []).map((player: any) => ({
                    id: asText(player.id ?? player.Id),
                    name: asText(player.name ?? player.Name),
                    guild_id: player.guild_id ?? player.guildId ?? player.GuildId ?? null,
                    guild_name: player.guild_name ?? player.guildName ?? player.GuildName ?? null,
                    alliance_name: player.alliance_name ?? player.allianceName ?? player.AllianceName ?? null,
                    kill_fame: asNumber(player.kill_fame ?? player.killFame ?? player.KillFame),
                    death_fame: asNumber(player.death_fame ?? player.deathFame ?? player.DeathFame),
                })) as T;
            }
            const nick = asText(args.nick).trim();
            let playerId = asText(args.playerId || args.player_id).trim();
            let matchedName = nick;
            if (!playerId && nick) {
                const matches = await fetchJson<any>(GAMEINFO_SERVICE[server], `/search?q=${encodeURIComponent(nick)}`);
                const hit =
                    (matches.players ?? []).find(
                        (player: any) => asText(player.name ?? player.Name).toLowerCase() === nick.toLowerCase(),
                    ) ?? matches.players?.[0];
                playerId = asText(hit?.id ?? hit?.Id);
                matchedName = asText(hit?.name ?? hit?.Name) || nick;
            }
            if (!playerId)
                throw new Error(
                    nick
                        ? `No se encontró «${nick}» en este servidor.`
                        : "Escribe el nombre del personaje para buscarlo.",
                );
            const [detail, kills, deaths] = await Promise.all([
                fetchJson<any>(GAMEINFO_SERVICE[server], `/players/${encodeURIComponent(playerId)}`),
                fetchJson<any[]>(GAMEINFO_SERVICE[server], `/players/${encodeURIComponent(playerId)}/kills`).catch(
                    () => [],
                ),
                fetchJson<any[]>(GAMEINFO_SERVICE[server], `/players/${encodeURIComponent(playerId)}/deaths`).catch(
                    () => [],
                ),
            ]);
            const stats = detail.LifetimeStatistics ?? detail.lifetimeStatistics ?? {};
            const pve = stats.PvE ?? stats.Pve ?? stats.pve ?? {};
            const equipmentRaw = detail.Equipment ?? detail.equipment ?? {};
            const latestEquipment = Object.fromEntries(
                ["MainHand", "OffHand", "Head", "Armor", "Shoes", "Cape", "Bag", "Mount", "Food", "Potion"].map(
                    slot => {
                        const item = equipmentRaw[slot] ?? equipmentRaw[slot[0].toLowerCase() + slot.slice(1)];
                        return [
                            slot,
                            item
                                ? {
                                      Type: item.Type ?? item.type ?? "",
                                      Quality: asNumber(item.Quality ?? item.quality),
                                      Count: asNumber(item.Count ?? item.count),
                                  }
                                : null,
                        ];
                    },
                ),
            );
            const fame = asNumber(detail.KillFame ?? detail.killFame);
            const playerSnapshot = {
                schema_version: 4,
                server,
                player_id: asText(detail.Id ?? detail.id ?? playerId),
                name: asText(detail.Name ?? detail.name ?? matchedName),
                guild_id: detail.GuildId ?? detail.guildId ?? null,
                guild_name: detail.GuildName ?? detail.guildName ?? null,
                alliance_name: detail.AllianceName ?? detail.allianceName ?? null,
                allianceTag: detail.AllianceName ?? detail.allianceName ?? null,
                kill_fame: fame,
                death_fame: asNumber(detail.DeathFame ?? detail.deathFame),
                pve_fame: asNumber(pve.Total ?? pve.total),
                lifetime_stats: {
                    pve: {
                        royal: asNumber(pve.Royal),
                        total: asNumber(pve.Total),
                        outlands: asNumber(pve.Outlands),
                        avalon: asNumber(pve.Avalon),
                        mists: asNumber(pve.Mists),
                        hellgate: asNumber(pve.Hellgate),
                        corrupted_dungeon: asNumber(pve.CorruptedDungeon),
                    },
                    gathering_total: asNumber(stats.Gathering?.All ?? stats.gathering?.all),
                    crafting_total: asNumber(stats.Crafting?.Total ?? stats.crafting?.total),
                    fishing_fame: asNumber(stats.FishingFame ?? stats.fishingFame),
                    farming_fame: asNumber(stats.FarmingFame ?? stats.farmingFame),
                },
                fame_ratio: asNumber(detail.FameRatio ?? detail.fameRatio),
                recent_kills: kills.length,
                recent_deaths: deaths.length,
                latest_item_power: asNumber(detail.AverageItemPower ?? detail.averageItemPower),
                latest_equipment: latestEquipment,
                combats: [],
                synced_at_utc: new Date().toISOString(),
            };
            writeWebStorage(`${REGION_SNAPSHOT_KEY}${server}`, JSON.stringify(playerSnapshot));
            const current = readConfig();
            persistConfig({
                ...current,
                active_server: server,
                player_name: playerSnapshot.name,
                player_id: playerSnapshot.player_id,
                region_sessions: {
                    ...(current.region_sessions ?? {}),
                    [server]: {
                        player_name: playerSnapshot.name,
                        player_id: playerSnapshot.player_id,
                        player_main_weapon: latestEquipment.MainHand?.Type ?? null,
                    },
                },
            });
            return playerSnapshot as T;
        }
        case "cmd_fetch_market_prices":
        case "cmd_fetch_crafting_prices":
            return (await fetchMarket(args)) as T;
        case "cmd_fetch_market_history": {
            const payload = args.payload ?? {};
            const server: AlbionServer = isAlbionServer(payload.server) ? payload.server : config.active_server;
            const requestedLocations = Array.isArray(payload.locations) ? payload.locations : [];
            const locations = (requestedLocations.length ? requestedLocations : MARKET_CITIES).join(",");
            const scale = [1, 6, 24].includes(payload.time_scale) ? payload.time_scale : 24;
            const query = new URLSearchParams({ "time-scale": String(scale), locations });
            if (payload.quality) query.set("qualities", String(payload.quality));
            const rows = await fetchJson<any[]>(
                MARKET_SERVICE[server],
                `/api/v2/stats/history/${encodeURIComponent(payload.item_id)}.json?${query}`,
            );
            const series = rows.map(row => ({
                city: asText(row.location ?? row.city),
                quality: asNumber(row.quality),
                points: (row.data ?? []).map((point: any) => ({
                    timestamp: asText(point.timestamp),
                    avg_price: asNumber(point.avg_price),
                    item_count: asNumber(point.item_count),
                })),
            }));
            const aggregate = new Map<string, { sum: number; count: number }>();
            for (const entry of series.flatMap(item => item.points)) {
                const current = aggregate.get(entry.timestamp) ?? { sum: 0, count: 0 };
                current.sum += entry.avg_price * entry.item_count;
                current.count += entry.item_count;
                aggregate.set(entry.timestamp, current);
            }
            const aggregated = [...aggregate]
                .map(([timestamp, value]) => ({
                    timestamp,
                    avg_price: value.count ? Math.round(value.sum / value.count) : 0,
                    item_count: value.count,
                }))
                .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
            return {
                server,
                item_id: payload.item_id,
                quality: payload.quality ?? 1,
                days: payload.days ?? 7,
                time_scale: scale,
                series,
                aggregated,
                warning: rows.length ? null : "Sin historial disponible",
                rate_limited: false,
                cooldown_secs: 0,
            } as T;
        }
        case "cmd_lookup_catalog_item":
            return (findWebCatalogItem(asText(args.itemId)) ?? null) as T;
        case "cmd_fetch_catalog_slice_prices": {
            const payload = args.payload ?? {};
            const response = await fetchMarket({
                payload: {
                    ...payload,
                    locations: [
                        "Caerleon",
                        "Bridgewatch",
                        "Fort Sterling",
                        "Lymhurst",
                        "Martlock",
                        "Thetford",
                        "Brecilien",
                        "Black Market",
                    ],
                },
            });
            return {
                server: response.server,
                quotes: response.items.map((item: any) => ({
                    item_id: item.item_id,
                    best_sell_price: item.cheapest_sell_price,
                    best_sell_city: item.cheapest_sell_city,
                    best_buy_price: item.highest_buy_price,
                    best_buy_city: item.highest_buy_city,
                    sell_stale: !item.cheapest_sell_price,
                    buy_stale: !item.highest_buy_price,
                    from_cache: false,
                })),
                from_cache_only: false,
                fetched_live_count: response.fetched_live_count,
                rate_limited: false,
                cooldown_secs: 0,
            } as T;
        }
        case "cmd_fetch_albion_news":
            return (await fetchNews(
                args.language === "en" ? "en" : "es",
                Math.max(1, Math.min(25, args.limit ?? 25)),
            )) as T;
        case "cmd_fetch_server_status": {
            const checked = new Date().toISOString();
            const statuses = await Promise.all(
                (["americas", "europe", "asia"] as const).map(async server => {
                    const service = `official-status-${server}`;
                    try {
                        const raw = await fetchJson<any>(service, "/");
                        const status = asText(raw.status).toLowerCase();
                        return [
                            server,
                            {
                                server,
                                status:
                                    status === "online"
                                        ? "online"
                                        : status.includes("maint")
                                          ? "maintenance"
                                          : "unknown",
                                raw_status: status,
                                message: asText(raw.message),
                                checked_at_utc: checked,
                            },
                        ];
                    } catch {
                        return [
                            server,
                            { server, status: "unknown", raw_status: "unknown", message: "", checked_at_utc: checked },
                        ];
                    }
                }),
            );
            return { ...Object.fromEntries(statuses), cached: false, checked_at_utc: checked } as T;
        }
        case "cmd_fetch_battles": {
            const server: AlbionServer = isAlbionServer(args.server) ? args.server : config.active_server;
            const page = args.page ?? null;
            const offset = page?.recent_offset ?? 0;
            const scope = args.scope ?? "recent";
            const params = new URLSearchParams({
                range: scope === "zvz" ? "week" : "day",
                limit: "50",
                offset: String(offset),
                sort: "recent",
            });
            if (args.guildId) params.set("guildId", args.guildId);
            const raw = await fetchJson<any[]>(GAMEINFO_SERVICE[server], `/battles?${params}`);
            const battles = raw
                .map((battle: any) => {
                    const id = asNumber(battle.id ?? battle.Id);
                    const rawGuilds = battle.guilds ?? battle.Guilds ?? [];
                    const guilds = Array.isArray(rawGuilds) ? rawGuilds : Object.values(rawGuilds);
                    const rawPlayers = battle.players ?? battle.Players ?? {};
                    const players = Array.isArray(rawPlayers) ? rawPlayers : Object.values(rawPlayers);
                    const guildNames = [
                        ...new Set(
                            [
                                ...guilds.map((guild: any) => asText(guild.name ?? guild.guildName)),
                                ...players.map((player: any) => asText(player.guildName ?? player.guild_name)),
                            ].filter(Boolean),
                        ),
                    ];
                    const alliances = [
                        ...new Set(
                            guilds
                                .map((guild: any) => asText(guild.allianceName ?? guild.alliance_name))
                                .filter(Boolean),
                        ),
                    ];
                    const sides = guilds
                        .map((guild: any) => ({
                            label: asText(guild.allianceName ?? guild.alliance_name ?? guild.name ?? guild.guildName),
                            alliance_name: guild.allianceName ?? guild.alliance_name ?? null,
                            primary_guild_name: asText(guild.name ?? guild.guildName),
                            guilds_count: 1,
                            players:
                                asNumber(guild.playersCount ?? guild.playerCount ?? guild.players?.length) ||
                                players.filter(
                                    (player: any) =>
                                        (player.guildName ?? player.guild_name) === (guild.name ?? guild.guildName),
                                ).length,
                            kills: asNumber(guild.kills),
                            deaths: asNumber(guild.deaths),
                            kill_fame: asNumber(guild.killFame ?? guild.kill_fame),
                        }))
                        .sort((a: any, b: any) => b.kill_fame - a.kill_fame);
                    const startTime = asText(battle.startTime ?? battle.start_time);
                    const endTime = asText(battle.endTime ?? battle.end_time);
                    const duration = Math.max(0, Date.parse(endTime) - Date.parse(startTime));
                    return {
                        id,
                        start_time: startTime,
                        end_time: endTime,
                        duration_secs: Number.isFinite(duration) ? Math.floor(duration / 1000) : 0,
                        total_fame: asNumber(battle.totalFame ?? battle.total_fame),
                        total_kills: asNumber(battle.totalKills ?? battle.total_kills),
                        total_players: asNumber(battle.totalPlayers ?? battle.total_players) || players.length,
                        matchup_label: guildNames.slice(0, 2).join(" vs ") || `Batalla #${id}`,
                        side_a: sides[0] ?? null,
                        side_b: sides[1] ?? null,
                        other_sides_count: Math.max(0, sides.length - 2),
                        guild_names: guildNames,
                        alliance_names: alliances,
                        contains_player_guild: false,
                    };
                })
                .filter(
                    (battle: any) =>
                        !args.query ||
                        battle.matchup_label.toLowerCase().includes(String(args.query).toLowerCase()) ||
                        battle.guild_names.some((name: string) =>
                            name.toLowerCase().includes(String(args.query).toLowerCase()),
                        ),
                );
            return {
                server,
                scope,
                battles,
                cached: false,
                warning: raw.length ? null : "empty",
                delayed_since: null,
                next_page:
                    raw.length === 50
                        ? {
                              recent_offset: offset + raw.length,
                              fame_offset: null,
                              weekly: false,
                              strict: false,
                              fresh: false,
                          }
                        : null,
            } as T;
        }
        case "cmd_fetch_battle_detail": {
            const server: AlbionServer = isAlbionServer(args.server) ? args.server : config.active_server;
            const raw = await fetchJson<any>(
                GAMEINFO_SERVICE[server],
                `/battles/${encodeURIComponent(String(args.battleId))}`,
            );
            return {
                id: asNumber(raw.id ?? raw.Id),
                server,
                start_time: asText(raw.startTime),
                end_time: asText(raw.endTime),
                duration_secs: 0,
                total_fame: asNumber(raw.totalFame),
                total_kills: asNumber(raw.totalKills),
                total_players: asNumber(raw.totalPlayers),
                matchup_label: `Batalla #${asNumber(raw.id ?? raw.Id)}`,
                side_a: null,
                side_b: null,
                other_sides_count: 0,
                guilds: [],
                top_killers: [],
                top_fame: [],
                weapons: [],
                cached: false,
            } as T;
        }
        case "cmd_translate_news_text":
            return { texts: args.payload?.texts ?? [], cached: false, provider: "original" } as T;
        case "cmd_get_listener_status":
            return {
                enabled: false,
                state: "stopped",
                adapter_id: null,
                debug_log_enabled: false,
                error_message: null,
            } as T;
        case "cmd_list_network_adapters":
            return [] as T;
        case "cmd_get_capture_diagnostic":
            return { os: "web", needs_permission: false, message: "Disponible en la app de escritorio" } as T;
        case "cmd_get_market_catalog_status":
        case "cmd_ensure_market_catalog":
            return {
                total_items: 0,
                source: "fallback",
                updated_at: null,
                warning: "El catálogo completo está disponible en la app de escritorio.",
            } as T;
        case "cmd_search_market_catalog": {
            const query = asText(args.query).trim().toLowerCase();
            const tier = args.tier == null ? null : asNumber(args.tier);
            const matches = webCatalogItems().filter(
                item =>
                    (!tier || item.tier === tier) &&
                    `${item.item_id} ${item.name_en} ${item.name_es}`.toLowerCase().includes(query),
            );
            if (/^t[4-8]_[a-z0-9_]+(?:@[0-4])?$/i.test(query)) {
                const itemId = query.toUpperCase();
                if (!matches.some(item => item.item_id.toLowerCase() === itemId.toLowerCase())) {
                    const [baseId, enchantment] = itemId.split("@");
                    const known = findWebCatalogItem(baseId);
                    if (known)
                        matches.unshift({
                            ...known,
                            item_id: itemId,
                            max_enchantment: enchantment ? Number(enchantment) : known.max_enchantment,
                        });
                }
            }
            return matches.slice(0, args.limit ?? 25) as T;
        }
        case "cmd_browse_market_catalog": {
            const payload = args.payload ?? {};
            const items = webCatalogItems().filter(
                item => (!payload.tier || item.tier === payload.tier) && item.category === payload.branch,
            );
            const offset = Math.max(0, payload.offset ?? 0);
            const page = items.slice(offset, offset + (payload.limit ?? 32));
            return {
                items: page,
                total: items.length,
                has_more: offset + page.length < items.length,
                supports_enchantment: true,
                max_enchantment: 4,
            } as T;
        }
        case "cmd_get_live_session_state":
            return {} as T;
        case "cmd_get_combat_loot_live_state":
            return {} as T;
        case "cmd_get_lan_qr_status":
        case "cmd_start_lan_qr":
        case "cmd_stop_lan_qr":
        case "cmd_update_lan_qr_prefs":
            return { running: false, available: false } as T;
        default:
            return await unavailableInWeb<T>(command);
    }
}
