import { createPriceCache, MARKET_CITIES, marketCity, marketItemId, marketKey } from "./aodpCache.ts";
import { parseUtcDate } from "./i18n.ts";
import { listen as tauriListen } from "@tauri-apps/api/event";
import type { AlbionServer, AppConfig, CatalogItem, Language, NewsBodyBlock } from "../types/endurance";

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

const WEB_CATALOG_ASSET = "/assets/albion-catalog.json.gz";
let cachedWebCatalog: CatalogItem[] | null = null;
let catalogLoad: Promise<CatalogItem[]> | null = null;

async function loadWebCatalog(): Promise<CatalogItem[]> {
    if (cachedWebCatalog) return cachedWebCatalog;
    if (catalogLoad) return catalogLoad;
    catalogLoad = (async () => {
        const response = await fetch(WEB_CATALOG_ASSET);
        if (!response.ok || !response.body) throw new Error(`Catálogo local no disponible (${response.status}).`);
        const catalog = response.headers.get("content-encoding")?.toLowerCase().includes("gzip")
            ? ((await response.json()) as CatalogItem[])
            : ((await new Response(
                  response.body.pipeThrough(new DecompressionStream("gzip")),
              ).json()) as CatalogItem[]);
        if (!Array.isArray(catalog) || !catalog.length) throw new Error("El catálogo local está vacío.");
        cachedWebCatalog = catalog;
        return cachedWebCatalog;
    })().finally(() => {
        catalogLoad = null;
    });
    return catalogLoad;
}

function findWebCatalogItem(itemId: string) {
    return cachedWebCatalog?.find(item => item.item_id.toLowerCase() === itemId.toLowerCase());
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

function field(value: any, ...keys: string[]) {
    for (const key of keys) {
        if (value?.[key] !== undefined && value[key] !== null) return value[key];
    }
    return undefined;
}

function normalizePlayerCombats(kills: any[], deaths: any[]) {
    const seen = new Set<number>();
    return [...kills.map(event => [event, "kill"] as const), ...deaths.map(event => [event, "death"] as const)]
        .flatMap(([event, outcome]) => {
            const eventId = asNumber(field(event, "EventId", "eventId", "event_id"));
            if (!eventId || seen.has(eventId)) return [];
            seen.add(eventId);
            const killer = field(event, "Killer", "killer") ?? {};
            const victim = field(event, "Victim", "victim") ?? {};
            const player = outcome === "kill" ? killer : victim;
            const opponent = outcome === "kill" ? victim : killer;
            const playerEquipment = field(player, "Equipment", "equipment") ?? {};
            const opponentEquipment = field(opponent, "Equipment", "equipment") ?? {};
            const inventory = field(victim, "Inventory", "inventory") ?? [];
            const participants = field(event, "Participants", "participants") ?? [];
            const groupMembers = field(event, "GroupMembers", "groupMembers", "group_members") ?? [];
            const playerWeapon = field(field(playerEquipment, "MainHand", "main_hand"), "Type", "type", "item_type");
            const opponentWeapon = field(
                field(opponentEquipment, "MainHand", "main_hand"),
                "Type",
                "type",
                "item_type",
            );
            return [
                {
                    event_id: eventId,
                    timestamp: asText(field(event, "TimeStamp", "timestamp")),
                    outcome,
                    opponent_name: asText(field(opponent, "Name", "name")),
                    opponent_guild: asText(field(opponent, "GuildName", "guildName", "guild_name")),
                    opponent_alliance: asText(
                        field(opponent, "AllianceTag", "allianceTag", "AllianceName", "allianceName", "alliance_name"),
                    ),
                    player_weapon: playerWeapon ? asText(playerWeapon) : null,
                    player_weapon_quality:
                        asNumber(field(field(playerEquipment, "MainHand", "main_hand"), "Quality", "quality")) || 1,
                    opponent_weapon: opponentWeapon ? asText(opponentWeapon) : null,
                    opponent_weapon_quality:
                        asNumber(field(field(opponentEquipment, "MainHand", "main_hand"), "Quality", "quality")) || 1,
                    player_item_power: asNumber(
                        field(player, "AverageItemPower", "averageItemPower", "average_item_power"),
                    ),
                    opponent_item_power: asNumber(
                        field(opponent, "AverageItemPower", "averageItemPower", "average_item_power"),
                    ),
                    fame: asNumber(
                        field(event, "TotalVictimKillFame", "totalVictimKillFame", "total_victim_kill_fame"),
                    ),
                    participants_count:
                        asNumber(field(event, "numberOfParticipants", "NumberOfParticipants", "participants_count")) ||
                        participants.length ||
                        groupMembers.length,
                    reported_participants: asNumber(
                        field(event, "numberOfParticipants", "NumberOfParticipants", "reported_participants"),
                    ),
                    assists: [],
                    group_members: groupMembers,
                    player_equipment: playerEquipment,
                    opponent_equipment: opponentEquipment,
                    victim_inventory: Array.isArray(inventory)
                        ? inventory.filter(Boolean).map((item: any) => ({
                              type_id: asText(field(item, "Type", "type", "item_type", "type_id")),
                              name_es: "",
                              name_en: "",
                              quality: asNumber(field(item, "Quality", "quality")),
                              count: asNumber(field(item, "Count", "count")),
                          }))
                        : [],
                    estimated_gear_value: 0,
                },
            ];
        })
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.event_id - a.event_id);
}

function decodeNewsEntities(text: string): string {
    return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
        const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
        if (code[0] !== "#") return named[code.toLowerCase()] ?? entity;
        const point =
            code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
        return Number.isFinite(point) ? String.fromCodePoint(point) : entity;
    });
}

function isEmbeddedMediaUrl(value: string): boolean {
    const url = value.trim().toLowerCase();
    return (
        /\.(?:mp4|webm|m4v|mov|m3u8)(?:[?#]|$)/.test(url) ||
        /(?:^|\/\/|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com)(?:[/?#]|$)/.test(url)
    );
}

function stripEmbeddedMediaJson(value: string): string {
    let output = "";
    let cursor = 0;
    while (cursor < value.length) {
        const start = value.indexOf("{", cursor);
        if (start < 0) break;
        let depth = 0;
        let quoted = false;
        let escaped = false;
        let end = -1;
        for (let index = start; index < value.length; index++) {
            const char = value[index];
            if (quoted) {
                if (escaped) escaped = false;
                else if (char === "\\") escaped = true;
                else if (char === '"') quoted = false;
                continue;
            }
            if (char === '"') quoted = true;
            else if (char === "{") depth++;
            else if (char === "}" && --depth === 0) {
                end = index + 1;
                break;
            }
        }
        if (end < 0) break;
        const object = value.slice(start, end);
        if (
            /(?:"?(?:src|source|sources|contenturl|videourl|embedurl|file|video)"?\s*:)/i.test(object) &&
            /\.(?:mp4|webm|m4v|mov|m3u8)|youtube\.com|youtu\.be|vimeo\.com/i.test(object)
        ) {
            output += value.slice(cursor, start) + " ";
            cursor = end;
        } else cursor = start + 1;
    }
    return output + value.slice(cursor);
}

function cleanNewsInline(text: string): string {
    return decodeNewsEntities(stripEmbeddedMediaJson(text))
        .replace(/\{[^{}]*(?:"?(?:src|source|sources|contenturl|videourl|embedurl|file)"?)[^{}]*\}/gi, " ")
        .replace(
            /\b(?:src|source|sources|contenturl|videourl|embedurl|file)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi,
            " ",
        )
        .replace(
            /(?:https?:)?\/\/(?:[^\s<>"')\]]+\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com)\/[^\s<>"')\]]*/gi,
            " ",
        )
        .replace(/(?:https?:)?\/\/[^\s<>"')\]]+\.(?:mp4|webm|m4v|mov|m3u8)(?:[?#][^\s<>"')\]]*)?/gi, " ")
        .replace(/\s+/g, " ")
        .replace(/\s+([,.;:!?])/g, "$1")
        .trim();
}

function normalizeNewsMarkup(value: unknown): string {
    return stripEmbeddedMediaJson(decodeNewsEntities(asText(value)))
        .replace(/\[img\][\s\S]*?\[\/img\]/gi, " ")
        .replace(
            /\[(?:video|iframe|previewyoutube|youtube)[^\]]*\][\s\S]*?\[\/(?:video|iframe|previewyoutube|youtube)\]/gi,
            " ",
        )
        .replace(/<video\b[^>]*>[\s\S]*?<\/video\s*>/gi, " ")
        .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, " ")
        .replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, " ")
        .replace(/<embed\b[^>]*\/?>/gi, " ")
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
        .replace(
            /\{[^{}]*(?:"?(?:src|source|sources|contenturl|videourl|embedurl|file)"?)[^{}]*(?:\.mp4|\.webm|youtube|vimeo)[^{}]*\}/gi,
            " ",
        )
        .replace(/\[h([1-6])\]([\s\S]*?)\[\/h\1\]/gi, "<h$1>$2</h$1>")
        .replace(/\[list\]/gi, "<ul>")
        .replace(/\[\/list\]/gi, "</ul>")
        .replace(/\[\*\]/g, "<li>")
        .replace(/\[\/\*\]/g, "</li>")
        .replace(/\[\/(?:b|i|u)\]/gi, "")
        .replace(/\[(?:b|i|u)\]/gi, "")
        .replace(/\[url=([^\]]+)\]/gi, '<a href="$1">')
        .replace(/\[\/url\]/gi, "</a>")
        .replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, anchor => {
            const href = anchor.match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2] ?? "";
            return isEmbeddedMediaUrl(href) ? " " : anchor;
        });
}

function fallbackNewsBlocks(value: string): NewsBodyBlock[] {
    const prepared = value
        .replace(/<(video|iframe|audio|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/<(?:source|embed)\b[^>]*\/?>/gi, " ")
        .replace(
            /\b(?:src|source|sources|contenturl|videourl|embedurl|file)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi,
            " ",
        )
        .replace(/<h[1-6]\b[^>]*>/gi, "\n@@HEADING@@")
        .replace(/<\/h[1-6]\s*>/gi, "\n")
        .replace(/<li\b[^>]*>/gi, "\n@@ITEM@@")
        .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|ul|ol|blockquote)\s*>/gi, "\n")
        .replace(/<(?:p|div|ul|ol|blockquote)\b[^>]*>/gi, "\n")
        .replace(/<[^>]*>/g, " ")
        .replace(/\[(?:\/?[a-z][^\]]*|\*)\]/gi, " ");
    const blocks: NewsBodyBlock[] = [];
    let list: string[] = [];
    const flushList = () => {
        if (list.length) blocks.push({ kind: "list", items: list });
        list = [];
    };
    for (const rawLine of prepared.split(/\n+/)) {
        const line = cleanNewsInline(rawLine.replace(/^\s*\*\*/, ""));
        if (!line) continue;
        if (line.startsWith("@@HEADING@@")) {
            flushList();
            blocks.push({ kind: "heading", text: cleanNewsInline(line.slice(11)) });
        } else if (line.startsWith("@@ITEM@@")) {
            list.push(cleanNewsInline(line.slice(8)));
        } else {
            flushList();
            blocks.push({ kind: "paragraph", text: line });
        }
    }
    flushList();
    return blocks;
}

function parseNewsBody(value: unknown): NewsBodyBlock[] {
    const source = normalizeNewsMarkup(value);
    if (typeof DOMParser === "undefined") return fallbackNewsBlocks(source);
    const doc = new DOMParser().parseFromString(source, "text/html");
    doc.querySelectorAll("script,style,video,source,iframe,audio,object,embed").forEach(node => node.remove());
    doc.querySelectorAll("a[href]").forEach(node => {
        if (isEmbeddedMediaUrl((node as HTMLAnchorElement).href)) node.remove();
    });
    const blocks: NewsBodyBlock[] = [];
    const inlineText = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
        if (!(node instanceof Element)) return "";
        if (["VIDEO", "SOURCE", "IFRAME", "AUDIO", "SCRIPT", "STYLE"].includes(node.tagName)) return "";
        const content = Array.from(node.childNodes)
            .map(child => inlineText(child))
            .join("");
        return node.tagName === "A" && isEmbeddedMediaUrl((node as HTMLAnchorElement).href) ? "" : ` ${content} `;
    };
    const emitText = (kind: "paragraph" | "heading", nodes: Node[]) => {
        const text = cleanNewsInline(nodes.map(inlineText).join(""));
        if (text) blocks.push({ kind, text });
    };
    const walk = (parent: ParentNode) => {
        let inline: Node[] = [];
        const flush = () => {
            emitText("paragraph", inline);
            inline = [];
        };
        for (const node of Array.from(parent.childNodes)) {
            if (
                node.nodeType === Node.TEXT_NODE ||
                (node instanceof Element &&
                    !/^(P|H[1-6]|UL|OL|LI|BR|IMG|BLOCKQUOTE|ARTICLE|SECTION|DIV)$/.test(node.tagName))
            ) {
                inline.push(node);
                continue;
            }
            if (node instanceof Element && node.tagName === "BR") {
                flush();
            } else if (node instanceof HTMLImageElement) {
                flush();
                const url = node.getAttribute("src") ?? "";
                if (url && !/\.mp4(?:$|[?#])/i.test(url))
                    blocks.push({ kind: "image", url: url.startsWith("//") ? `https:${url}` : url });
            } else if (node instanceof Element && /^H[1-6]$/.test(node.tagName)) {
                flush();
                emitText("heading", Array.from(node.childNodes));
            } else if (node instanceof Element && ["UL", "OL"].includes(node.tagName)) {
                flush();
                const items = Array.from(node.children)
                    .filter(child => child.tagName === "LI")
                    .map(child => cleanNewsInline(inlineText(child)))
                    .filter(Boolean);
                if (items.length) blocks.push({ kind: "list", items });
            } else if (node instanceof Element && node.tagName === "LI") {
                flush();
                emitText("paragraph", Array.from(node.childNodes));
            } else if (node instanceof Element && ["P", "BLOCKQUOTE"].includes(node.tagName)) {
                flush();
                emitText("paragraph", Array.from(node.childNodes));
            } else if (node instanceof Element) {
                flush();
                walk(node);
            }
        }
        flush();
    };
    walk(doc.body);
    return blocks;
}

function cleanNewsText(value: unknown): string {
    return parseNewsBody(value)
        .map(block => (block.kind === "list" ? block.items.join(" ") : block.kind === "image" ? "" : block.text))
        .filter(Boolean)
        .join("\n\n");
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
            const itemRows = rows
                .filter(row => String(row.item_id).toLowerCase() === itemId.toLowerCase())
                .map(row => {
                    const sell = asNumber(row.sell_price_min);
                    const buy = asNumber(row.buy_price_max);
                    const sellDate = asText(row.sell_price_min_date);
                    const buyDate = asText(row.buy_price_max_date);
                    const stale = (date: string) => (() => {
                        const time = parseUtcDate(date)?.getTime();
                        return time === undefined || time > now + 300_000 || now - time > 86_400_000;
                    })();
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
            const byCity = new Map<string, any>();
            for (const quote of itemRows) {
                const city = byCity.get(quote.city) ?? {
                    city: quote.city,
                    quality: 0,
                    sell_quality: 0,
                    buy_quality: 0,
                    sell_price_min: 0,
                    sell_price_min_date: "",
                    buy_price_max: 0,
                    buy_price_max_date: "",
                    fetched_at: now,
                    is_stale: true,
                    sell_stale: true,
                    buy_stale: true,
                };
                if (quote.sell_price_min > 0 && (!city.sell_price_min || (city.sell_stale && !quote.sell_stale) ||
                    (city.sell_stale === quote.sell_stale && quote.sell_price_min < city.sell_price_min))) {
                    city.sell_price_min = quote.sell_price_min;
                    city.sell_price_min_date = quote.sell_price_min_date;
                    city.sell_quality = quote.sell_quality;
                    city.sell_stale = quote.sell_stale;
                }
                if (quote.buy_price_max > 0 && (!city.buy_price_max || (city.buy_stale && !quote.buy_stale) ||
                    (city.buy_stale === quote.buy_stale && quote.buy_price_max > city.buy_price_max))) {
                    city.buy_price_max = quote.buy_price_max;
                    city.buy_price_max_date = quote.buy_price_max_date;
                    city.buy_quality = quote.buy_quality;
                    city.buy_stale = quote.buy_stale;
                }
                city.quality = city.sell_quality || city.buy_quality || quote.quality;
                city.is_stale = city.sell_stale && city.buy_stale;
                byCity.set(quote.city, city);
            }
            const quotes = [...byCity.values()];
            const validAsks = quotes.filter(quote => quote.sell_price_min > 0 && !quote.sell_stale);
            const validBids = quotes.filter(quote => quote.buy_price_max > 0 && !quote.buy_stale);
            const cheapest = validAsks.sort((a, b) => a.sell_price_min - b.sell_price_min)[0];
            const highest = validBids.sort((a, b) => b.buy_price_max - a.buy_price_max)[0];
            const blackMarket = quotes.find(quote => quote.city === "Black Market");
            const bestRoute = (premium: boolean) =>
                itemRows
                    .filter(
                        ask =>
                            ask.city !== "Black Market" &&
                            ask.sell_price_min > 0 &&
                            !ask.sell_stale &&
                            ask.quality > 0 &&
                            (!quality || ask.quality === quality),
                    )
                    .flatMap(ask =>
                        itemRows
                            .filter(
                                bid =>
                                    bid.quality === ask.quality &&
                                    bid.buy_price_max > 0 &&
                                    !bid.buy_stale &&
                                    (!quality || bid.quality === quality),
                            )
                            .map(bid => ({
                                quoted_at:
                                    Math.min(Date.parse(ask.sell_price_min_date), Date.parse(bid.buy_price_max_date)) /
                                    1000,
                                from: ask.city,
                                to: bid.city,
                                quality: ask.quality,
                                cost: ask.sell_price_min,
                                profit:
                                    bid.buy_price_max -
                                    Math.round((bid.buy_price_max * (premium ? 400 : 800)) / 10_000) -
                                    ask.sell_price_min,
                            })),
                    )
                    .filter(route => Number.isFinite(route.quoted_at))
                    .sort((a, b) => b.profit - a.profit)[0] ?? null;
            const resale = bestRoute(false);
            const premiumResale = bestRoute(true);
            const catalogItem = findWebCatalogItem(itemId);
            return {
                item_id: itemId,
                display_name_en: catalogItem?.name_en ?? itemId,
                display_name_es: catalogItem?.name_es ?? itemId,
                quality,
                supports_quality: catalogItem?.supports_quality ?? true,
                supports_enchantment: catalogItem?.supports_enchantment ?? true,
                quotes,
                cheapest_sell_city: cheapest?.city ?? null,
                cheapest_sell_price: cheapest?.sell_price_min ?? 0,
                cheapest_sell_quality: cheapest?.sell_quality ?? 0,
                highest_buy_city: highest?.city ?? null,
                highest_buy_price: highest?.buy_price_max ?? 0,
                highest_buy_quality: highest?.buy_quality ?? 0,
                black_market_buy_price: blackMarket?.buy_price_max ?? 0,
                black_market_buy_quality: blackMarket?.buy_quality ?? null,
                black_market_sell_price: blackMarket?.sell_price_min ?? 0,
                arbitrage_profit_silver: resale?.profit ?? 0,
                resale,
                premium_resale: premiumResale,
            };
        }),
        from_cache_only: false,
        fetched_live_count: rows.length,
        warning: rows.length ? null : "Sin cotizaciones recientes en este servidor",
        rate_limited: false,
        cooldown_secs: 0,
    };
}

function objectEntries(value: any): [string, any][] {
    if (Array.isArray(value)) return value.map((row, index) => [String(index), row]);
    return value && typeof value === "object" ? Object.entries(value) : [];
}

function battleRepresentativeOrder(a: any, b: any) {
    return (
        b.players - a.players ||
        b.kills - a.kills ||
        b.kill_fame - a.kill_fame ||
        (a.guild_name < b.guild_name ? -1 : a.guild_name > b.guild_name ? 1 : 0)
    );
}

function formatSideHeadline(allianceName: string | null, primaryGuildName: string) {
    if (!allianceName) return primaryGuildName;
    return allianceName.toLowerCase() === primaryGuildName.toLowerCase()
        ? `[${allianceName}]`
        : `[${allianceName}] ${primaryGuildName}`;
}

function rankBattleSides(guilds: any[], alliances: any[]) {
    const sideMap = new Map<string, any>();
    for (const g of guilds) {
        const ally = g.alliance_name ? String(g.alliance_name).trim() : "";
        const key = ally
            ? `ally:${ally.toLowerCase()}`
            : `guild:${String(g.guild_id || g.guild_name).toLowerCase()}`;
        let acc = sideMap.get(key);
        if (!acc) {
            acc = { primary: g, guilds_count: 0, players: 0, kills: 0, deaths: 0, kill_fame: 0 };
            sideMap.set(key, acc);
        }
        acc.guilds_count += 1;
        acc.players += g.players;
        acc.kills += g.kills;
        acc.deaths += g.deaths;
        acc.kill_fame += g.kill_fame;
        if (battleRepresentativeOrder(g, acc.primary) < 0) acc.primary = g;
    }
    for (const ally of alliances) {
        const key = `ally:${String(ally.guild_name).toLowerCase()}`;
        if (!ally.players && !sideMap.has(key)) continue;
        let acc = sideMap.get(key);
        if (!acc) {
            acc = { primary: ally, guilds_count: 0, players: 0, kills: 0, deaths: 0, kill_fame: 0 };
            sideMap.set(key, acc);
        }
        acc.players = Math.max(acc.players, ally.players);
        acc.kills = Math.max(acc.kills, ally.kills);
        acc.deaths = Math.max(acc.deaths, ally.deaths);
        acc.kill_fame = Math.max(acc.kill_fame, ally.kill_fame);
    }
    const sides = [...sideMap.values()].map(acc => {
        const alliance_name = acc.primary.alliance_name ?? null;
        const primary_guild_name = acc.primary.guild_name;
        return {
            label: formatSideHeadline(alliance_name, primary_guild_name),
            alliance_name,
            primary_guild_name,
            guilds_count: acc.guilds_count,
            players: acc.players,
            kills: acc.kills,
            deaths: acc.deaths,
            kill_fame: acc.kill_fame,
        };
    });
    const maxPlayers = Math.max(1, ...sides.map(s => s.players));
    const maxKills = Math.max(1, ...sides.map(s => s.kills));
    const maxFame = Math.max(1, ...sides.map(s => s.kill_fame));
    const dominance = (s: any) =>
        (s.players / maxPlayers) * 0.5 + (s.kills / maxKills) * 0.25 + (s.kill_fame / maxFame) * 0.25;
    return sides.sort(
        (a, b) =>
            dominance(b) - dominance(a) ||
            b.players - a.players ||
            b.kills - a.kills ||
            b.kill_fame - a.kill_fame ||
            a.label.localeCompare(b.label),
    );
}

function normalizeBattleDetail(raw: any, server: AlbionServer) {
    const allianceEntries = objectEntries(field(raw, "alliances", "Alliances"));
    const allianceNames = new Map<string, string>();
    const allianceStats: any[] = [];
    for (const [key, row] of allianceEntries) {
        const id = asText(field(row, "id", "Id", "allianceId", "AllianceId") ?? key);
        const name = asText(field(row, "name", "Name", "allianceName", "AllianceName") ?? key);
        if (id && name) allianceNames.set(id.toLowerCase(), name);
        if (name) {
            const roster = field(row, "players", "Players");
            allianceStats.push({
                guild_id: id || name,
                guild_name: name,
                alliance_id: id || null,
                alliance_name: name,
                players:
                    asNumber(field(row, "playerCount", "playersCount")) ||
                    (typeof roster === "object" && roster !== null ? objectEntries(roster).length : asNumber(roster)),
                kills: asNumber(field(row, "kills", "Kills")),
                deaths: asNumber(field(row, "deaths", "Deaths")),
                kill_fame: asNumber(field(row, "killFame", "KillFame", "kill_fame")),
            });
        }
    }

    const guildsById = new Map<string, any>();
    const guildsByName = new Map<string, any>();
    for (const [key, row] of objectEntries(field(raw, "guilds", "Guilds"))) {
        const id = asText(field(row, "guildId", "GuildId", "id", "Id") ?? key);
        const name = asText(field(row, "guildName", "GuildName", "name", "Name") ?? key);
        if (!name) continue;
        const allianceId = asText(field(row, "allianceId", "AllianceId"));
        const playerRoster = field(row, "players", "Players");
        const guild = {
            guild_id: id || name,
            guild_name: name,
            alliance_id: allianceId || null,
            alliance_name:
                asText(field(row, "allianceName", "AllianceName")) ||
                allianceNames.get(allianceId.toLowerCase()) ||
                null,
            players:
                asNumber(field(row, "playerCount", "playersCount")) ||
                (typeof playerRoster === "object" && playerRoster !== null
                    ? objectEntries(playerRoster).length
                    : asNumber(playerRoster)),
            kills: asNumber(field(row, "kills", "Kills")),
            deaths: asNumber(field(row, "deaths", "Deaths")),
            kd_ratio: 0,
            kill_fame: asNumber(field(row, "killFame", "KillFame", "kill_fame")),
        };
        guild.kd_ratio = guild.kills / Math.max(1, guild.deaths);
        guildsById.set(guild.guild_id.toLowerCase(), guild);
        guildsByName.set(guild.guild_name.toLowerCase(), guild);
    }

    const rosterByGuild = new Map<string, { players: number; kills: number; deaths: number; fame: number }>();
    const players = objectEntries(field(raw, "players", "Players")).map(([key, player]) => {
        const guildId = asText(field(player, "guildId", "GuildId"));
        const guildName = asText(field(player, "guildName", "GuildName", "guild_name"));
        const allianceId = asText(field(player, "allianceId", "AllianceId"));
        const allianceName =
            asText(field(player, "allianceName", "AllianceName", "alliance")) ||
            allianceNames.get(allianceId.toLowerCase()) ||
            null;
        let guild =
            (guildId && guildsById.get(guildId.toLowerCase())) ||
            (guildName && guildsByName.get(guildName.toLowerCase()));
        if (!guild && guildName) {
            guild = {
                guild_id: guildId || guildName,
                guild_name: guildName,
                alliance_id: allianceId || null,
                alliance_name: allianceName,
                players: 0,
                kills: 0,
                deaths: 0,
                kd_ratio: 0,
                kill_fame: 0,
            };
            guildsById.set(guild.guild_id.toLowerCase(), guild);
            guildsByName.set(guildName.toLowerCase(), guild);
        }
        const kills = asNumber(field(player, "kills", "Kills"));
        const deaths = asNumber(field(player, "deaths", "Deaths"));
        const fame = asNumber(field(player, "killFame", "KillFame", "kill_fame"));
        if (guild) {
            const totals = rosterByGuild.get(guild.guild_id.toLowerCase()) ?? {
                players: 0,
                kills: 0,
                deaths: 0,
                fame: 0,
            };
            totals.players++;
            totals.kills += kills;
            totals.deaths += deaths;
            totals.fame += fame;
            rosterByGuild.set(guild.guild_id.toLowerCase(), totals);
        }
        const equipment = field(player, "Equipment", "equipment") ?? {};
        const mainHand = field(equipment, "MainHand", "main_hand");
        return {
            id: asText(field(player, "id", "Id") ?? key),
            name: asText(field(player, "name", "Name")),
            guild_id: guildId || null,
            guild_name: guildName || null,
            alliance_name: allianceName,
            kills,
            deaths,
            kill_fame: fame,
            weapon: mainHand
                ? {
                      name: asText(field(player, "name", "Name")),
                      guild: guildName || null,
                      alliance: allianceName,
                      weapon: asText(field(mainHand, "Type", "type", "item_type")),
                      quality: asNumber(field(mainHand, "Quality", "quality")),
                  }
                : null,
        };
    });
    const guilds = [...guildsById.values()]
        .map(guild => {
            const roster = rosterByGuild.get(guild.guild_id.toLowerCase());
            if (roster) {
                guild.players = Math.max(guild.players, roster.players);
                if (!guild.kills) guild.kills = roster.kills;
                if (!guild.deaths) guild.deaths = roster.deaths;
                if (!guild.kill_fame) guild.kill_fame = roster.fame;
            }
            guild.kd_ratio = guild.kills / Math.max(1, guild.deaths);
            return guild;
        })
        .sort((a, b) => b.kill_fame - a.kill_fame || b.players - a.players);
    const mvpOrder = (a: any, b: any) => b.kill_fame - a.kill_fame || b.kills - a.kills;
    const mappedPlayers = players.filter(player => player.name);
    const id = asNumber(field(raw, "id", "Id"));
    const startTime = asText(field(raw, "startTime", "StartTime", "start_time"));
    const endTime = asText(field(raw, "endTime", "EndTime", "end_time"));
    const durationMs = Date.parse(endTime) - Date.parse(startTime);
    const sides = rankBattleSides(guilds, allianceStats);
    const summedSidePlayers = sides.reduce((sum, side) => sum + side.players, 0);
    const topSides = sides.slice(0, 2);
    return {
        id,
        server,
        start_time: startTime,
        end_time: endTime,
        duration_secs: Number.isFinite(durationMs) ? Math.max(0, Math.floor(durationMs / 1000)) : 0,
        total_fame: asNumber(field(raw, "totalFame", "TotalFame", "total_fame")),
        total_kills: asNumber(field(raw, "totalKills", "TotalKills", "total_kills")),
        total_players: Math.max(
            summedSidePlayers,
            mappedPlayers.length,
            asNumber(field(raw, "totalPlayers", "TotalPlayers", "playerCount", "PlayerCount")),
        ),
        matchup_label: topSides.map(side => side.label).join(" vs ") || `Batalla #${id}`,
        side_a: sides[0] ?? null,
        side_b: sides[1] ?? null,
        other_sides_count: Math.max(0, sides.length - 2),
        guilds,
        top_killers: [...mappedPlayers]
            .sort((a, b) => b.kills - a.kills || mvpOrder(a, b))
            .filter(player => player.kills || player.kill_fame)
            .slice(0, 5),
        top_fame: [...mappedPlayers]
            .sort(mvpOrder)
            .filter(player => player.kill_fame)
            .slice(0, 5),
        weapons: players.flatMap(player => (player.weapon ? [player.weapon] : [])),
        cached: false,
    };
}

function normalizeBattleKills(raw: any[], battleId: number, server: AlbionServer) {
    const kills = raw.flatMap(event => {
        const eventId = asNumber(field(event, "EventId", "eventId"));
        const killer = field(event, "Killer", "killer") ?? {};
        const victim = field(event, "Victim", "victim") ?? {};
        if (!eventId || !field(killer, "Name", "name") || !field(victim, "Name", "name")) return [];
        const actorWeapon = (actor: any) => {
            const equipment = field(actor, "Equipment", "equipment") ?? {};
            const slot = field(equipment, "MainHand", "main_hand");
            return slot
                ? {
                      name: asText(field(actor, "Name", "name")),
                      guild: asText(field(actor, "GuildName", "guildName")) || null,
                      alliance:
                          asText(field(actor, "AllianceTag", "allianceTag", "AllianceName", "allianceName")) || null,
                      weapon: asText(field(slot, "Type", "type", "item_type")),
                      quality: asNumber(field(slot, "Quality", "quality")),
                  }
                : null;
        };
        const participants = field(event, "Participants", "participants") ?? [];
        const weapons = [killer, victim, ...participants].map(actorWeapon).filter(Boolean);
        const participantsCount =
            asNumber(field(event, "numberOfParticipants", "NumberOfParticipants")) || participants.length;
        return [
            {
                event_id: eventId,
                timestamp: asText(field(event, "TimeStamp", "timestamp")),
                killer_name: asText(field(killer, "Name", "name")),
                killer_guild: asText(field(killer, "GuildName", "guildName")) || null,
                killer_alliance:
                    asText(field(killer, "AllianceTag", "allianceTag", "AllianceName", "allianceName")) || null,
                killer_weapon: asText(actorWeapon(killer)?.weapon) || null,
                killer_weapon_quality: asNumber(actorWeapon(killer)?.quality) || 1,
                killer_ip: asNumber(field(killer, "AverageItemPower", "averageItemPower")),
                victim_name: asText(field(victim, "Name", "name")),
                victim_guild: asText(field(victim, "GuildName", "guildName")) || null,
                victim_alliance:
                    asText(field(victim, "AllianceTag", "allianceTag", "AllianceName", "allianceName")) || null,
                victim_weapon: asText(actorWeapon(victim)?.weapon) || null,
                victim_weapon_quality: asNumber(actorWeapon(victim)?.quality) || 1,
                victim_ip: asNumber(field(victim, "AverageItemPower", "averageItemPower")),
                kill_fame: asNumber(field(event, "TotalVictimKillFame", "totalVictimKillFame")),
                participants: participantsCount,
                reported_participants: asNumber(field(event, "numberOfParticipants", "NumberOfParticipants")),
                weapons,
            },
        ];
    });
    const unique = [...new Map(kills.map(kill => [kill.event_id, kill])).values()];
    unique.sort((a, b) => b.kill_fame - a.kill_fame || b.event_id - a.event_id);
    return { battle_id: battleId, server, kills: unique.slice(0, 20), cached: false };
}

const webPrices = createPriceCache<any[]>();

function mergeWebPrices(previous: any[], incoming: any[]) {
    const rows = new Map(previous.map(row => [asNumber(row.quality), row]));
    for (const row of incoming) {
        const quality = asNumber(row.quality);
        const old = rows.get(quality);
        const next = { ...row };
        for (const side of ["sell_price_min", "buy_price_max"]) {
            const field = side + "_date";
            const time = (entry: any) => parseUtcDate(asText(entry?.[field]))?.getTime() ?? -Infinity;
            if (asNumber(old?.[side]) > 0 && (!(asNumber(row[side]) > 0) || time(old) > time(row))) {
                next[side] = old[side];
                next[field] = old[field];
            }
        }
        rows.set(quality, next);
    }
    return [...rows.values()];
}

async function fetchMarket(args: WebArgs) {
    await loadWebCatalog().catch(() => []);
    const payload = args.payload ?? {};
    const server: AlbionServer = isAlbionServer(payload.server) ? payload.server : "americas";
    const ids = [...new Set<string>((Array.isArray(payload.item_ids) ? payload.item_ids : [])
        .slice(0, 20).map(marketItemId).filter(Boolean))];
    const cities: string[] = payload.locations?.length ? payload.locations : MARKET_CITIES;
    const quality = payload.quality ?? 1;
    const ttl = readConfig().price_cache_ttl_secs * 1000;
    const missingIds = new Set<string>();
    const missingCities = new Map<string, string>();
    let request: Promise<any[]> | undefined;
    const rows = await Promise.all(ids.flatMap(id => cities.map(city => webPrices.get(
        marketKey(server, id, quality, city),
        () => {
            missingIds.add(id);
            missingCities.set(marketCity(city), city);
            request ??= Promise.resolve().then(() => {
                const items = [...missingIds].map(encodeURIComponent).join(",");
                const locations = encodeURIComponent([...missingCities.values()].join(","));
                const qualities = quality > 0 ? `&qualities=${quality}` : "";
                return fetchJson<any[]>(MARKET_SERVICE[server],
                    `/api/v2/stats/prices/${items}.json?locations=${locations}${qualities}`);
            });
            return request.then(response => response.filter(row =>
                marketItemId(asText(row.item_id)) === id && marketCity(asText(row.city ?? row.location)) === marketCity(city)));
        },
        ttl, !!payload.force_refresh, undefined, mergeWebPrices,
    ).catch(error => ({ error })))));
    const available = rows.flatMap(row => Array.isArray(row) ? row : []);
    const failure = rows.find(row => !Array.isArray(row));
    if (failure && !available.length && !Array.isArray(failure)) throw failure.error;
    return marketResponse(server, ids, available, quality);
}

function normalizeNewsItem(item: any, source: string) {
    const body = item.contents ?? item.summary ?? "";
    return {
        id: asText(item.gid ?? item.id ?? item.url),
        title: cleanNewsText(item.title),
        summary: cleanNewsText(body),
        url: asText(item.url),
        image_url: newsImage(item),
        category: "",
        source,
        published_at_utc: item.date
            ? new Date(asNumber(item.date) * 1000).toISOString()
            : asText(item.published_at_utc),
        body_blocks: parseNewsBody(body),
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
            const articleLinks = `a[href*="/${language}/news/"]`;
            items = anchors
                .flatMap(anchor => {
                    const url = new URL(anchor.getAttribute("href") ?? "", "https://albiononline.com").href;
                    const title = (anchor.textContent ?? "").trim();
                    if (!title || seen.has(url)) return [];
                    seen.add(url);
                    const semanticArticle = anchor.closest("article");
                    const listItem = anchor.closest("li");
                    let article =
                        semanticArticle ??
                        (listItem?.querySelectorAll(articleLinks).length === 1 && listItem.querySelector("img")
                            ? listItem
                            : null);
                    if (!article) {
                        let parent = anchor.parentElement;
                        let candidate: HTMLElement | null = null;
                        while (parent && parent !== doc.body) {
                            if (parent.matches("main, body")) break;
                            const links = parent.querySelectorAll(articleLinks);
                            if (links.length > 1) break;
                            if (links.length === 1 && parent.querySelector("img")) candidate = parent;
                            parent = parent.parentElement;
                        }
                        article = candidate ?? listItem ?? anchor.parentElement;
                    }
                    const image = article?.querySelector("img")?.getAttribute("src") ?? null;
                    return [
                        normalizeNewsItem(
                            {
                                id: url,
                                title,
                                url,
                                summary: article?.innerHTML ?? article?.textContent?.trim() ?? "",
                                image,
                            },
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
            const gathering = stats.Gathering ?? stats.gathering ?? {};
            const gatheringAll = gathering.All ?? gathering.all ?? 0;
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
                    gathering_total: asNumber(gatheringAll.Total ?? gatheringAll.total ?? gatheringAll),
                    crafting_total: asNumber(stats.Crafting?.Total ?? stats.crafting?.total),
                    fishing_fame: asNumber(stats.FishingFame ?? stats.fishingFame),
                    farming_fame: asNumber(stats.FarmingFame ?? stats.farmingFame),
                },
                fame_ratio: asNumber(detail.FameRatio ?? detail.fameRatio),
                recent_kills: kills.length,
                recent_deaths: deaths.length,
                latest_item_power: asNumber(detail.AverageItemPower ?? detail.averageItemPower),
                latest_equipment: latestEquipment,
                combats: normalizePlayerCombats(kills, deaths),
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
        case "cmd_parse_chest_log": {
            const { parseWebChestLog } = await import("./webEconomy.ts");
            return parseWebChestLog(asText(args.raw), args.timeFilter ?? null) as T;
        }
        case "cmd_parse_external_loot_log": {
            const { parseExternalLootLog } = await import("./webEconomy.ts");
            return parseExternalLootLog(asText(args.raw), asText(args.callerSource)) as T;
        }
        case "cmd_run_audit": {
            const { runWebAudit } = await import("./webEconomy.ts");
            return runWebAudit(args.input) as T;
        }
        case "cmd_calculate_split": {
            const { calculateWebSplit } = await import("./webEconomy.ts");
            return calculateWebSplit(args.input, args.language === "en" ? "en" : "es") as T;
        }
        case "cmd_get_crafting_recipe": {
            const catalog = await loadWebCatalog().catch(() => []);
            const { getWebCraftingRecipe } = await import("./webCrafting.ts");
            return (await getWebCraftingRecipe(asText(args.itemId), args.enchantment, catalog)) as T;
        }
        case "cmd_ensure_crafting_recipes": {
            const { getEmbeddedRecipeCount } = await import("./webCrafting.ts");
            const total = await getEmbeddedRecipeCount();
            return { total_recipes: total, source: "verified_embedded", updated_at: null, warning: null } as T;
        }
        case "cmd_calculate_crafting_profit": {
            const { calculateWebCraftingProfit } = await import("./webCrafting.ts");
            return calculateWebCraftingProfit(args.input) as T;
        }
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
        case "cmd_fetch_news_article_body": {
            const articleUrl = new URL(asText(args.url));
            if (
                articleUrl.protocol !== "https:" ||
                articleUrl.hostname !== "albiononline.com" ||
                !/^\/(?:es|en)\/news\//i.test(articleUrl.pathname)
            ) {
                throw new Error("No se pudo cargar el artículo.");
            }
            const response = await fetch(proxyUrl("official-news", articleUrl.pathname), {
                headers: { Accept: "text/html" },
            });
            if (!response.ok) throw new Error(`Artículo no disponible (${response.status}).`);
            const html = await response.text();
            const doc = typeof DOMParser === "undefined" ? null : new DOMParser().parseFromString(html, "text/html");
            const article =
                doc?.querySelector("main article, article[class*=content], main [class*=article-content], main") ??
                doc?.body;
            const body = parseNewsBody(article?.innerHTML ?? html);
            const image = article?.querySelector("img")?.getAttribute("src") ?? null;
            return { body_blocks: body, image_url: image, is_spanish: articleUrl.pathname.startsWith("/es/") } as T;
        }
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
                    const detail = normalizeBattleDetail(battle, server);
                    const guildNames = detail.guilds.map((g: any) => g.guild_name).filter(Boolean);
                    const alliances = [
                        ...new Set([
                            ...detail.guilds.map((g: any) => g.alliance_name).filter(Boolean),
                            ...objectEntries(field(battle, "alliances", "Alliances"))
                                .map(([, row]) => asText(field(row, "name", "Name", "allianceName", "AllianceName")))
                                .filter(Boolean),
                        ]),
                    ];
                    return {
                        id: detail.id,
                        start_time: detail.start_time,
                        end_time: detail.end_time,
                        duration_secs: detail.duration_secs,
                        total_fame: detail.total_fame,
                        total_kills: detail.total_kills,
                        total_players: detail.total_players,
                        matchup_label: detail.matchup_label,
                        side_a: detail.side_a,
                        side_b: detail.side_b,
                        other_sides_count: detail.other_sides_count,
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
            return normalizeBattleDetail(raw, server) as T;
        }
        case "cmd_fetch_battle_notable_kills": {
            const server: AlbionServer = isAlbionServer(args.server) ? args.server : config.active_server;
            const battleId = asNumber(args.battleId);
            const raw = await fetchJson<any[]>(
                GAMEINFO_SERVICE[server],
                `/events/battle/${encodeURIComponent(String(battleId))}?limit=51&offset=0`,
            );
            return normalizeBattleKills(raw, battleId, server) as T;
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
        case "cmd_ensure_market_catalog": {
            try {
                const items = await loadWebCatalog();
                return { total_items: items.length, source: "live", updated_at: Date.now(), warning: null } as T;
            } catch {
                return {
                    total_items: cachedWebCatalog?.length ?? 0,
                    source: cachedWebCatalog ? "cached" : "fallback",
                    updated_at: null,
                    warning: "No se pudo cargar el catálogo de Albion.",
                } as T;
            }
        }
        case "cmd_search_market_catalog": {
            const query = asText(args.query).trim().toLowerCase();
            const tier = args.tier == null ? null : asNumber(args.tier);
            const items = await loadWebCatalog();
            const matches = items.filter(
                item =>
                    (!tier || item.tier === tier) &&
                    `${item.item_id} ${item.name_en} ${item.name_es} ${/\b(?:stew|guiso)\b/i.test(`${item.name_en} ${item.name_es}`) ? "estofado stew guiso" : ""}`
                        .toLowerCase()
                        .includes(query),
            );
            if (/^t[1-8]_[a-z0-9_]+(?:@[0-4])?$/i.test(query)) {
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
            const catalog = await loadWebCatalog();
            const items = catalog.filter(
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
            return {
                zoneName: null, zoneId: null, zoneParentId: null, contentType: null,
                silverPickups: null, respec: null, marketMailIncome: 0, marketMailSpent: 0, marketMailCount: 0,
            } as T;
        case "cmd_get_combat_loot_live_state":
            return {
                connected: false, in_party: false, party_member_count: 0, party_started_at_ms: null,
                zone_name: null, combat_elapsed_ms: 0, party_members: [], party_loot_feed: [], updated_at_ms: 0,
            } as T;
        case "cmd_get_farming_month":
            return {
                days: [], estimated_silver: 0, fame: null, chests: 0, loot_bags: null, best_session_silver: null,
                market_mail_net: 0, market_mail_net_total: 0,
            } as T;
        case "cmd_get_farming_summary":
            return {
                server: args.server, player_name: args.playerName, range: args.range, estimated_silver: 0,
                active_minutes: 0, dungeons_completed: 0, chests_green: 0, chests_blue: 0, chests_purple: 0,
                chests_gold: 0, chests_total: 0, items_looted: 0, active_days: 0, best_drop: null, daily_series: [],
            } as T;
        case "cmd_get_lan_qr_status":
        case "cmd_start_lan_qr":
        case "cmd_stop_lan_qr":
        case "cmd_update_lan_qr_prefs":
            return { running: false, available: false } as T;
        default:
            return await unavailableInWeb<T>(command);
    }
}
