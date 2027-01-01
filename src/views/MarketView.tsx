import {
    ArrowLeft,
    Clock,
    Globe,
    Hammer,
    Info,
    Lock,
    Pin,
    PinOff,
    RefreshCw,
    Search,
    TrendingUp,
    X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { CraftingCalculator, type CraftingInitialItem } from "../components/CraftingCalculator";
import { GlassSelect } from "../components/GlassSelect";
import { MarketPriceChart, TIMEFRAME_OPTIONS, type MarketTimeframe } from "../components/MarketPriceChart";
import { Panel, SubTabBar } from "../components/ui";
import {
    buildEnchantedItemId,
    isRawAlbionItemId,
    itemSupportsEnchantment,
    itemSupportsQuality,
    maxEnchantmentForItem,
    parseEnchantmentFromItemId,
    parseItemTier,
    replaceItemTier,
    stripEnchantmentFromItemId,
} from "../lib/albionItems";
import { fuzzySearchMarketCatalog } from "../lib/catalogSearch";
import {
    formatCompactSilver,
    formatHumanTimestamp,
    formatSilver,
    qualityLabel,
    qualityShortLabel,
    serverLabel,
    TEXT,
} from "../lib/i18n";
import { QUOTE_MAX_AGE_MS, quoteSide } from "../lib/marketQuotes";
import { useDismissLayer } from "../lib/shortcuts";
import { api } from "../lib/tauri";
import { useQuoteClock } from "../lib/useQuoteClock";
import type {
    AlbionServer,
    CatalogBrowseResponse,
    CatalogItem,
    CatalogSlicePriceQuote,
    CatalogStatus,
    Language,
    MarketBrowseBranch,
    MarketHistoryResponse,
    MarketQueryResponse,
} from "../types/endurance";

interface MarketViewProps {
    language: Language;
    server: AlbionServer;
    onNotify: (msg: string) => void;
}

type MarketSubTab = "prices" | "crafting";
type ExplorerBranchId = "pinned" | MarketBrowseBranch;

interface FocusedItemRef {
    baseId: string;
    nameEn: string;
    nameEs: string;
    supportsQuality: boolean;
    supportsEnchantment: boolean;
    maxEnchantment: number;
}

interface PinnedItem {
    itemId: string;
    baseId: string;
    enchantment: number;
    nameEn: string;
    nameEs: string;
    supportsQuality: boolean;
    supportsEnchantment: boolean;
    maxEnchantment: number;
}

interface DropdownRect {
    top: number;
    left: number;
    width: number;
}

interface HistoryCacheEntry {
    fetchedAt: number;
    data: MarketHistoryResponse;
}

interface FilterPillOption {
    id: string;
    labelEs: string;
    labelEn: string;
}

const detailAction =
    "endurance-press endurance-sunlight-hover relative border border-white/10 bg-white/5 font-medium text-zinc-200 hover:border-white/[0.18] hover:text-white focus-visible:text-ice disabled:opacity-50";
const TIERS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const QUALITIES = [0, 1, 2, 3, 4, 5] as const;
const MAX_PINNED_ITEMS = 6;
const HISTORY_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_HISTORY_CACHE_ENTRIES = 60;
const MAX_SLICE_PRICE_CACHE_ENTRIES = 800;
const INITIAL_BROWSE_LIMIT = 250;
const BROWSE_PAGE_SIZE = 32;

const PRIMARY_BRANCHES: readonly {
    id: MarketBrowseBranch;
    labelEs: string;
    labelEn: string;
}[] = [
    { id: "weapons", labelEs: "Armas", labelEn: "Weapons" },
    { id: "armor", labelEs: "Armaduras", labelEn: "Armor" },
    { id: "accessories", labelEs: "Accesorios", labelEn: "Accessories" },
    { id: "mounts", labelEs: "Monturas", labelEn: "Mounts" },
    { id: "resources", labelEs: "Recursos", labelEn: "Resources" },
    {
        id: "consumables_tools",
        labelEs: "Consumibles y Herramientas",
        labelEn: "Consumables & Tools",
    },
];

const WEAPON_FAMILIES: readonly FilterPillOption[] = [
    { id: "all", labelEs: "Todas", labelEn: "All" },
    { id: "swords", labelEs: "Espadas", labelEn: "Swords" },
    { id: "axes", labelEs: "Hachas", labelEn: "Axes" },
    { id: "bows", labelEs: "Arcos", labelEn: "Bows" },
    { id: "crossbows", labelEs: "Ballestas", labelEn: "Crossbows" },
    { id: "daggers", labelEs: "Dagas", labelEn: "Daggers" },
    { id: "spears", labelEs: "Lanzas", labelEn: "Spears" },
    { id: "maces", labelEs: "Mazas", labelEn: "Maces" },
    { id: "hammers", labelEs: "Martillos", labelEn: "Hammers" },
    { id: "gloves", labelEs: "Guantes", labelEn: "War Gloves" },
    { id: "fire", labelEs: "Fuego", labelEn: "Fire" },
    { id: "frost", labelEs: "Hielo", labelEn: "Frost" },
    { id: "holy", labelEs: "Sagrado", labelEn: "Holy" },
    { id: "nature", labelEs: "Naturaleza", labelEn: "Nature" },
    { id: "arcane", labelEs: "Arcano", labelEn: "Arcane" },
    { id: "cursed", labelEs: "Maldito", labelEn: "Cursed" },
    { id: "shapeshifter", labelEs: "Cambiaformas", labelEn: "Shapeshifter" },
];

const ARMOR_MATERIALS: readonly FilterPillOption[] = [
    { id: "all", labelEs: "Todas", labelEn: "All" },
    { id: "cloth", labelEs: "Tela", labelEn: "Cloth" },
    { id: "leather", labelEs: "Cuero", labelEn: "Leather" },
    { id: "plate", labelEs: "Placas", labelEn: "Plate" },
];

const ARMOR_SLOTS: readonly FilterPillOption[] = [
    { id: "all", labelEs: "Todas", labelEn: "All" },
    { id: "head", labelEs: "Cascos", labelEn: "Helmets" },
    { id: "chest", labelEs: "Pecheras", labelEn: "Armor" },
    { id: "shoes", labelEs: "Botas", labelEn: "Shoes" },
];

const ACCESSORY_KINDS: readonly FilterPillOption[] = [
    { id: "all", labelEs: "Todos", labelEn: "All" },
    { id: "capes", labelEs: "Capas", labelEn: "Capes" },
    { id: "bags", labelEs: "Bolsas", labelEn: "Bags" },
    { id: "offhand", labelEs: "Mano secundaria", labelEn: "Off-hand" },
];

const RESOURCE_KINDS: readonly FilterPillOption[] = [
    { id: "raw", labelEs: "Brutos", labelEn: "Raw" },
    { id: "refined", labelEs: "Refinados", labelEn: "Refined" },
    {
        id: "hearts_artifacts",
        labelEs: "Corazones y Artefactos",
        labelEn: "Hearts & Artifacts",
    },
];

const CONSUMABLE_TOOL_KINDS: readonly FilterPillOption[] = [
    { id: "all", labelEs: "Todos", labelEn: "All" },
    { id: "meals", labelEs: "Comidas", labelEn: "Food" },
    { id: "potions", labelEs: "Pociones", labelEn: "Potions" },
    { id: "tomes", labelEs: "Tomos", labelEn: "Tomes" },
    { id: "tools", labelEs: "Herramientas", labelEn: "Tools" },
];

function compactCatalogTileName(raw: string, language: Language): string {
    const clean = raw.trim();
    if (!clean) return "";
    if (language === "es") {
        return clean
            .replace(/\s+del\s+(principiante|novato|jornalero|adepto|experto|maestro|gran maestro|anciano)$/i, "")
            .replace(/\s+de\s+principiante$/i, "")
            .trim();
    }
    return clean
        .replace(/^(Beginner's|Novice's|Journeyman's|Adept's|Expert's|Master's|Grandmaster's|Elder's)\s+/i, "")
        .trim();
}

function enchantBadgeTone(enchant: number): string {
    switch (enchant) {
        case 4:
            return "border-white/30 bg-white/10 text-white";
        case 1:
        case 2:
        case 3:
            return "border-white/[0.16] bg-white/[0.07] text-zinc-100";
        default:
            return "border-white/[0.12] bg-white/[0.04] text-zinc-200";
    }
}

function qualityBadgeTone(quality: number): string {
    switch (quality) {
        case 5:
            return "border-white/30 bg-white/10 text-white";
        case 4:
        case 3:
        case 2:
            return "border-white/[0.14] bg-white/[0.06] text-zinc-200";
        default:
            return "border-white/[0.09] bg-white/[0.04] text-zinc-400";
    }
}

function QualityBadge({ quality, language }: { quality: number; language: Language }) {
    if (quality < 1 || quality > 5) return null;
    return (
        <span
            title={qualityLabel(quality, language)}
            className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${qualityBadgeTone(quality)}`}
        >
            {qualityShortLabel(quality, language)}
        </span>
    );
}

function QuoteAge({ side, language }: { side: ReturnType<typeof quoteSide>; language: Language }) {
    if (side.unitPrice <= 0) return null;
    const { label, exactUtc } = formatHumanTimestamp(side.date, language);
    return (
        <span
            title={exactUtc}
            className={"block text-[11px] font-medium " + (side.stale ? "text-sapphire" : "text-slate-400")}
        >
            {side.stale ? (language === "es" ? "Antiguo" : "Old") + " · " : ""}
            {exactUtc ? label : language === "es" ? "Sin fecha" : "Undated"}
        </span>
    );
}

function TileAge({ price, language }: { price?: CatalogSlicePriceQuote; language: Language }) {
    if (!price || !(price.best_sell_price > 0 ? price.sell_stale : price.buy_stale)) return null;
    return <small className="ml-1 text-[10px] text-sapphire">{language === "es" ? "Antiguo" : "Old"}</small>;
}

// Retain the landing page and bounded, region-keyed quotes, never the full catalog.
let landingPage: CatalogBrowseResponse | undefined;
let recentPrices: Record<string, CatalogSlicePriceQuote> = {};
let recentStatus: CatalogStatus | null = null;

const CatalogTile = memo(function CatalogTile({
    item,
    language,
    previewId,
    appliedEnch,
    quality,
    priceQuote,
    slicePricesLoading,
    selectCatalogItem,
}: {
    item: CatalogItem;
    language: Language;
    previewId: string;
    appliedEnch: number;
    quality: number;
    priceQuote?: CatalogSlicePriceQuote;
    slicePricesLoading: boolean;
    selectCatalogItem: (item: CatalogItem) => void;
}) {
    const isEs = language === "es";
    const fullName = isEs ? item.name_es : item.name_en;
    const shortLabel = compactCatalogTileName(fullName, language) || fullName;

    const sellPrice = priceQuote?.best_sell_price ?? 0;
    const buyPrice = priceQuote?.best_buy_price ?? 0;
    const displayPrice = sellPrice > 0 ? sellPrice : buyPrice;

    return (
        <button
            type="button"
            onClick={() => selectCatalogItem(item)}
            className="endurance-press endurance-sunlight-hover relative wl-defer [contain-intrinsic-block-size:auto_220px] group flex flex-col items-center gap-2 rounded-lg px-2 py-3 text-center hover:bg-white/[0.04]"
        >
            <div className="relative">
                <AlbionItemIcon
                    itemId={previewId}
                    quality={quality > 0 ? quality : 1}
                    size={128}
                    alt={shortLabel}
                    className="size-28! border-0! bg-transparent! object-contain xl:size-32!"
                />
                {item.tier > 0 && (
                    <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-canvas px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-200">
                        T{item.tier}
                        {appliedEnch > 0 ? `.${appliedEnch}` : ""}
                    </span>
                )}
            </div>
            <span className="w-full flex-1 text-[13.5px] leading-snug wrap-anywhere font-semibold text-zinc-100 transition-colors group-hover:text-white">
                {shortLabel}
            </span>
            <div className="flex h-5 items-center justify-center">
                {displayPrice > 0 ? (
                    <span
                        className={`tabular-nums text-[14px] font-semibold leading-none ${
                            sellPrice > 0 ? "text-zinc-100" : "text-zinc-400"
                        }`}
                    >
                        {formatCompactSilver(displayPrice, language)}
                        <TileAge price={priceQuote} language={language} />
                    </span>
                ) : slicePricesLoading && !priceQuote ? (
                    <span className="h-3 w-12 animate-pulse rounded bg-white/[0.06]" />
                ) : (
                    <span className="text-[12px] text-zinc-400">—</span>
                )}
            </div>
        </button>
    );
});

export function MarketView({ language, server, onNotify }: MarketViewProps) {
    const t = TEXT[language];
    const isEs = language === "es";

    const [premiumResale, setPremiumResale] = useState(false);
    const [subTab, setSubTab] = useState<MarketSubTab>("prices");
    const [craftingInitialItem, setCraftingInitialItem] = useState<CraftingInitialItem | null>(null);

    const [searchQuery, setSearchQuery] = useState("");
    const [tierFilter, setTierFilter] = useState<number | null>(null);
    const [enchantment, setEnchantment] = useState<number>(0);
    // Default Quality = 0 ("Todas" / All qualities) so gear immediately shows real multi-city prices.
    const [quality, setQuality] = useState<number>(0);
    const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
    const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(recentStatus);
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);
    const [highlightIdx, setHighlightIdx] = useState(0);

    // Structured Albion branch navigator state
    const [activeBranch, setActiveBranch] = useState<ExplorerBranchId>("weapons");
    const [weaponFamily, setWeaponFamily] = useState<string>("all");
    const [armorMaterial, setArmorMaterial] = useState<string>("all");
    const [armorSlot, setArmorSlot] = useState<string>("all");
    const [accessoryKind, setAccessoryKind] = useState<string>("all");
    const [resourceKind, setResourceKind] = useState<string>("raw");
    const [consumableKind, setConsumableKind] = useState<string>("all");

    const [browseItems, setBrowseItems] = useState<CatalogItem[]>(landingPage?.items ?? []);
    const [browseTotal, setBrowseTotal] = useState<number>(landingPage?.total ?? 0);
    const [browseHasMore, setBrowseHasMore] = useState<boolean>(landingPage?.has_more ?? false);
    const [browseMaxEnchant, setBrowseMaxEnchant] = useState<number>(landingPage?.max_enchantment ?? 4);
    const [browseLoading, setBrowseLoading] = useState(!landingPage);
    const [browseLoadingMore, setBrowseLoadingMore] = useState<boolean>(false);
    const browseSeqRef = useRef(0);
    const browseFlight = useRef<number | null>(null);
    const loadedBrowseKey = useRef<string | null>(null);
    const browseItemsRef = useRef(browseItems);
    browseItemsRef.current = browseItems;

    // Lightweight visible-slice prices keyed by `${server}:${effectiveItemId}`
    const [slicePrices, setSlicePrices] = useState<Record<string, CatalogSlicePriceQuote>>(recentPrices);
    useEffect(() => {
        recentPrices = slicePrices;
    }, [slicePrices]);
    const revalidated = useRef(new Set<string>());
    const slicePricesRef = useRef<Record<string, CatalogSlicePriceQuote>>({});
    slicePricesRef.current = slicePrices;
    const [slicePricesLoading, setSlicePricesLoading] = useState<boolean>(false);
    const slicePriceSeqRef = useRef(0);

    // Never auto-load a hardcoded item on entry: show the structured Albion branch navigator first.
    const [focusedItem, setFocusedItem] = useState<FocusedItemRef | null>(null);
    const [selectionNonce, setSelectionNonce] = useState(0);
    const [pinnedItems, setPinnedItems] = useState<PinnedItem[]>([]);

    const [loading, setLoading] = useState(false);
    const [response, setResponse] = useState<MarketQueryResponse | null>(null);
    const [cooldownRemaining, setCooldownRemaining] = useState<number>(0);

    const [historyLoading, setHistoryLoading] = useState(false);
    const [historyRequested, setHistoryRequested] = useState(false);
    const [historyTimeframe, setHistoryTimeframe] = useState<MarketTimeframe>("7D");
    const [historyCity, setHistoryCity] = useState<string>("avg");
    const [compareCity, setCompareCity] = useState<string>("");
    const [historyData, setHistoryData] = useState<MarketHistoryResponse | null>(null);

    const searchBoxRef = useRef<HTMLDivElement>(null);
    const searchInputWrapRef = useRef<HTMLDivElement>(null);
    const dropdownPortalRef = useRef<HTMLDivElement>(null);
    const requestSeqRef = useRef(0);
    const historySeqRef = useRef(0);
    const selectionSeq = useRef(0);
    const historyFlight = useRef<number | null>(null);
    const priceFlight = useRef<number | null>(null);
    const historyCacheRef = useRef<Map<string, HistoryCacheEntry>>(new Map());
    const lastHistoryItemKeyRef = useRef<string>("");
    const focusedBaseIdRef = useRef<string | null>(null);
    const priceErrorRef = useRef("");
    priceErrorRef.current = isEs
        ? "No se pudieron actualizar los precios. Inténtalo de nuevo."
        : "Could not refresh prices. Please try again.";
    const onNotifyRef = useRef(onNotify);
    onNotifyRef.current = onNotify;
    focusedBaseIdRef.current = focusedItem?.baseId ?? null;
    const lastCatalogQueryRef = useRef<{ query: string; tier: number | null }>({
        query: "",
        tier: null,
    });

    // Silently ensure local catalog is loaded on first open
    useEffect(() => {
        let active = true;
        let ensured = false;
        if (!recentStatus)
            api.getMarketCatalogStatus()
                .then(st => {
                    if (active && !ensured) {
                        recentStatus = st;
                        setCatalogStatus(st);
                    }
                })
                .catch(() => {
                    /* ignore outside Tauri */
                });
        api.ensureMarketCatalog(false)
            .then(st => {
                if (active) {
                    ensured = true;
                    recentStatus = st;
                    setCatalogStatus(st);
                }
            })
            .catch(() => {
                /* ignore outside Tauri */
            });
        return () => {
            active = false;
        };
    }, []);

    useLayoutEffect(() => {
        return () => {
            selectionSeq.current++;
        };
    }, [subTab, language, server]);

    useLayoutEffect(() => {
        setCatalogMatches([]);
        if (!searchQuery.trim() || subTab !== "prices") return;
        let active = true;
        const timer = setTimeout(() => {
            fuzzySearchMarketCatalog(searchQuery, tierFilter, 12, language)
                .then(matches => {
                    if (!active) return;
                    lastCatalogQueryRef.current = {
                        query: searchQuery,
                        tier: tierFilter,
                    };
                    setCatalogMatches(matches);
                    setHighlightIdx(0);
                })
                .catch(() => {
                    if (active) setCatalogMatches([]);
                });
        }, 60);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [searchQuery, tierFilter, catalogStatus?.total_items, language, subTab]);

    const showAutocomplete = dropdownOpen && searchQuery.trim().length > 0;

    const updateDropdownPosition = useCallback(() => {
        const anchor = searchInputWrapRef.current;
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        setDropdownRect({
            top: rect.bottom + 8,
            left: rect.left,
            width: rect.width,
        });
    }, []);

    useLayoutEffect(() => {
        if (!showAutocomplete) return;
        updateDropdownPosition();
        window.addEventListener("resize", updateDropdownPosition);
        window.addEventListener("scroll", updateDropdownPosition, true);
        return () => {
            window.removeEventListener("resize", updateDropdownPosition);
            window.removeEventListener("scroll", updateDropdownPosition, true);
        };
    }, [showAutocomplete, updateDropdownPosition]);

    useEffect(() => {
        function handleOutsideClick(e: MouseEvent) {
            const target = e.target as Node;
            const inBox = searchBoxRef.current?.contains(target);
            const inPortal = dropdownPortalRef.current?.contains(target);
            if (!inBox && !inPortal) {
                if (dropdownOpen) selectionSeq.current++;
                setDropdownOpen(false);
            }
        }
        document.addEventListener("mousedown", handleOutsideClick);
        return () => document.removeEventListener("mousedown", handleOutsideClick);
    }, [dropdownOpen]);

    // Fall back to weapons branch automatically if all pinned items are removed while viewing Fijados
    useEffect(() => {
        if (activeBranch === "pinned" && pinnedItems.length === 0) {
            setActiveBranch("weapons");
        }
    }, [activeBranch, pinnedItems.length]);

    const activeBrowseParams = useMemo(() => {
        if (activeBranch === "pinned") return null;
        switch (activeBranch) {
            case "weapons":
                return {
                    branch: "weapons" as MarketBrowseBranch,
                    sub_filter: weaponFamily,
                    slot_filter: null,
                };
            case "armor":
                return {
                    branch: "armor" as MarketBrowseBranch,
                    sub_filter: armorMaterial,
                    slot_filter: armorSlot,
                };
            case "accessories":
                return {
                    branch: "accessories" as MarketBrowseBranch,
                    sub_filter: accessoryKind,
                    slot_filter: null,
                };
            case "mounts":
                return {
                    branch: "mounts" as MarketBrowseBranch,
                    sub_filter: null,
                    slot_filter: null,
                };
            case "resources":
                return {
                    branch: "resources" as MarketBrowseBranch,
                    sub_filter: resourceKind,
                    slot_filter: null,
                };
            case "consumables_tools":
                return {
                    branch: "consumables_tools" as MarketBrowseBranch,
                    sub_filter: consumableKind,
                    slot_filter: null,
                };
        }
    }, [activeBranch, weaponFamily, armorMaterial, armorSlot, accessoryKind, resourceKind, consumableKind]);

    // Browse verified real items from the loaded Rust catalog whenever branch/filters/tier/catalog change
    useLayoutEffect(() => {
        setBrowseLoadingMore(false);
        if (!activeBrowseParams || subTab !== "prices") return;
        const seq = ++browseSeqRef.current;
        browseFlight.current = seq;
        const landing =
            activeBrowseParams.branch === "weapons" && activeBrowseParams.sub_filter === "all" && tierFilter === null;
        const key = JSON.stringify([activeBrowseParams, tierFilter]);
        const returning = loadedBrowseKey.current === key;
        const cached = landing ? landingPage : undefined;
        if (cached && !returning) {
            setBrowseItems(cached.items);
            setBrowseTotal(cached.total);
            setBrowseMaxEnchant(cached.max_enchantment);
            setBrowseHasMore(cached.has_more);
        }
        if (!returning) loadedBrowseKey.current = cached ? key : null;
        setBrowseLoading(!returning && !cached);
        const filters = {
            branch: activeBrowseParams.branch,
            sub_filter: activeBrowseParams.sub_filter,
            slot_filter: activeBrowseParams.slot_filter,
            tier: tierFilter,
        };
        async function loadInitialItems() {
            const first = await api.browseMarketCatalog({
                ...filters,
                offset: 0,
                limit: INITIAL_BROWSE_LIMIT,
            });
            // The local catalog may cap each response below the requested limit.
            const items = [...first.items];
            let page = first;
            while (
                seq === browseSeqRef.current &&
                page.has_more &&
                page.items.length > 0 &&
                items.length < Math.min(first.total, INITIAL_BROWSE_LIMIT)
            ) {
                page = await api.browseMarketCatalog({
                    ...filters,
                    offset: items.length,
                    limit: INITIAL_BROWSE_LIMIT - items.length,
                });
                items.push(...page.items);
            }
            return { ...first, items, has_more: items.length < first.total };
        }
        loadInitialItems()
            .then(res => {
                if (seq !== browseSeqRef.current) return;
                if (landing) landingPage = res;
                loadedBrowseKey.current = key;
                // A refresh of the first page must preserve subsequent pages already visible.
                const prior = browseItemsRef.current;
                const keepPages =
                    returning &&
                    res.has_more &&
                    prior.length > res.items.length &&
                    res.items.every((item, i) => item.item_id === prior[i].item_id);
                const items = keepPages ? [...res.items, ...prior.slice(res.items.length, res.total)] : res.items;
                setBrowseItems(items);
                setBrowseTotal(res.total);
                setBrowseHasMore(items.length > 0 && items.length < res.total);
                setBrowseMaxEnchant(res.max_enchantment);
            })
            .catch(() => {
                if (seq !== browseSeqRef.current) return;
                if (cached || returning) return;
                setBrowseItems([]);
                setBrowseTotal(0);
                setBrowseHasMore(false);
                setBrowseMaxEnchant(0);
            })
            .finally(() => {
                if (seq === browseSeqRef.current) {
                    browseFlight.current = null;
                    setBrowseLoading(false);
                }
            });
        return () => {
            browseSeqRef.current++;
        };
    }, [activeBrowseParams, tierFilter, catalogStatus?.total_items, subTab]);

    async function handleLoadMoreBrowse() {
        const seq = browseSeqRef.current;
        if (!activeBrowseParams || browseFlight.current === seq || !browseHasMore) return;
        browseFlight.current = seq;
        setBrowseLoadingMore(true);
        try {
            const res = await api.browseMarketCatalog({
                branch: activeBrowseParams.branch,
                sub_filter: activeBrowseParams.sub_filter,
                slot_filter: activeBrowseParams.slot_filter,
                tier: tierFilter,
                offset: browseItems.length,
                limit: BROWSE_PAGE_SIZE,
            });
            if (seq !== browseSeqRef.current) return;
            const unique = new Map(browseItems.map(item => [item.item_id, item]));
            for (const item of res.items) unique.set(item.item_id, item);
            setBrowseItems([...unique.values()]);
            setBrowseTotal(res.total);
            setBrowseHasMore(res.has_more && unique.size > browseItems.length);
        } catch {
            /* ignore */
        } finally {
            if (seq === browseSeqRef.current) {
                browseFlight.current = null;
                setBrowseLoadingMore(false);
            }
        }
    }

    const maxEnchantmentAllowed = useMemo(() => {
        if (focusedItem) {
            const ruleMax = maxEnchantmentForItem(focusedItem.baseId);
            if (!focusedItem.supportsEnchantment || ruleMax === 0) return 0;
            return Math.min(ruleMax, focusedItem.maxEnchantment);
        }
        if (activeBranch === "pinned") {
            return Math.max(0, ...pinnedItems.map(p => (p.supportsEnchantment ? p.maxEnchantment : 0)));
        }
        return browseMaxEnchant;
    }, [focusedItem, activeBranch, pinnedItems, browseMaxEnchant]);

    const supportsEnchantment = maxEnchantmentAllowed > 0;

    const effectiveEnchantment = supportsEnchantment ? Math.min(enchantment, maxEnchantmentAllowed) : 0;

    const effectiveItemId = useMemo(() => {
        if (!focusedItem) return "";
        return buildEnchantedItemId(focusedItem.baseId, effectiveEnchantment, maxEnchantmentAllowed);
    }, [focusedItem, effectiveEnchantment, maxEnchantmentAllowed]);

    const supportsQuality = useMemo(() => {
        if (!focusedItem || !effectiveItemId) return true;
        return focusedItem.supportsQuality && itemSupportsQuality(effectiveItemId);
    }, [focusedItem, effectiveItemId]);

    const effectiveQuality = supportsQuality ? quality : 1;

    // Compute effective item IDs & per-item qualities for currently visible catalog items
    const visibleSliceTargets = useMemo(() => {
        if (subTab !== "prices" || focusedItem) return [];
        if (activeBranch === "pinned") {
            return pinnedItems.map(p => {
                const supportsQ = p.supportsQuality && itemSupportsQuality(p.itemId);
                return {
                    itemId: p.itemId,
                    quality: supportsQ ? effectiveQuality : 1,
                };
            });
        }
        return browseItems.map(item => {
            const ruleMax = maxEnchantmentForItem(item.item_id);
            const itemMaxEnch =
                item.supports_enchantment === false
                    ? 0
                    : item.max_enchantment !== undefined
                      ? Math.min(ruleMax, item.max_enchantment)
                      : ruleMax;
            const appliedEnch = itemMaxEnch > 0 ? Math.min(effectiveEnchantment, itemMaxEnch) : 0;
            const itemId = buildEnchantedItemId(item.item_id, appliedEnch, itemMaxEnch);
            const supportsQ = item.supports_quality !== false && itemSupportsQuality(itemId);
            return {
                itemId,
                quality: supportsQ ? effectiveQuality : 1,
            };
        });
    }, [subTab, focusedItem, activeBranch, pinnedItems, browseItems, effectiveEnchantment, effectiveQuality, server]);

    // Revalidate visible quotes once per visit. New pages request only missing IDs.
    useEffect(() => {
        revalidated.current.clear();
    }, []);

    useEffect(() => {
        const targets = visibleSliceTargets.filter(({ itemId, quality: itemQ }) => {
            const cacheKey = `${server}:${itemId}:${itemQ}`;
            return !revalidated.current.has(cacheKey) || !(cacheKey in slicePricesRef.current);
        });
        if (!targets.length) {
            setSlicePricesLoading(false);
            return;
        }
        const seq = ++slicePriceSeqRef.current;
        const targetServer = server;
        const targetQuality = effectiveQuality;
        const qualityByItemId = new Map<string, number>();
        for (const target of targets) {
            qualityByItemId.set(target.itemId, target.quality);
        }

        // Keep requests bounded even when the initial catalog spans several pages.
        async function loadQuotes(cacheOnly: boolean) {
            for (let i = 0; i < targets.length; i += BROWSE_PAGE_SIZE) {
                if (seq !== slicePriceSeqRef.current) return;
                const batchTargets = targets.slice(i, i + BROWSE_PAGE_SIZE);
                const batch = batchTargets.map(t => t.itemId);
                const res = await api
                    .fetchCatalogSlicePrices({
                        server: targetServer,
                        item_ids: batch,
                        quality: targetQuality,
                        cache_only: cacheOnly,
                    })
                    .catch(() => null);
                if (seq !== slicePriceSeqRef.current) return;
                if (!res) continue;
                if (!cacheOnly) {
                    batchTargets.forEach(t => revalidated.current.add(`${targetServer}:${t.itemId}:${t.quality}`));
                }
                if (!res.quotes.length) continue;
                setSlicePrices(prev => {
                    const next = { ...prev };
                    for (const q of res.quotes) {
                        const itemQ = qualityByItemId.get(q.item_id) ?? targetQuality;
                        const key = `${targetServer}:${q.item_id}:${itemQ}`;
                        if (!cacheOnly || (!prev[key] && (q.best_sell_price > 0 || q.best_buy_price > 0))) {
                            next[key] = q;
                        }
                    }
                    const keys = Object.keys(next);
                    for (let j = 0; j < keys.length - MAX_SLICE_PRICE_CACHE_ENTRIES; j++) {
                        delete next[keys[j]];
                    }
                    return next;
                });
            }
        }

        const missing = targets.some(
            ({ itemId, quality: itemQ }) => !slicePricesRef.current[`${server}:${itemId}:${itemQ}`],
        );
        if (missing) void loadQuotes(true);
        setSlicePricesLoading(missing);
        const timer = setTimeout(() => {
            void loadQuotes(false).finally(() => {
                if (seq === slicePriceSeqRef.current) setSlicePricesLoading(false);
            });
        }, 160);

        return () => {
            clearTimeout(timer);
            slicePriceSeqRef.current += 1;
        };
    }, [visibleSliceTargets, server, effectiveQuality]);

    const activeTimeframeMeta = useMemo(
        () => TIMEFRAME_OPTIONS.find(tf => tf.id === historyTimeframe) ?? TIMEFRAME_OPTIONS[1],
        [historyTimeframe],
    );

    const historyCacheKey = useMemo(
        () =>
            `${server}:${effectiveItemId}:${effectiveQuality}:${activeTimeframeMeta.timeScale}:${activeTimeframeMeta.days}`,
        [server, effectiveItemId, effectiveQuality, activeTimeframeMeta.timeScale, activeTimeframeMeta.days],
    );

    const lastQuoteKey = useRef("");
    const queryFocusedItem = useCallback(
        async (itemId: string, targetServer: AlbionServer, targetQuality: number, forceLive: boolean) => {
            if (!itemId) {
                requestSeqRef.current += 1;
                setLoading(false);
                lastQuoteKey.current = "";
                setResponse(null);
                setHistoryData(null);
                setCooldownRemaining(0);
                return;
            }

            if (priceFlight.current === requestSeqRef.current) return;
            const seq = ++requestSeqRef.current;
            priceFlight.current = seq;
            const key = `${targetServer}:${itemId}:${targetQuality}`;
            const warm = !forceLive && lastQuoteKey.current === key;
            if (!warm) lastQuoteKey.current = "";

            // Phase 1: Serve any cached SQLite rows immediately so switching items never flashes blank.
            if (!forceLive && !warm) {
                try {
                    const cached = await api.fetchMarketPrices({
                        server: targetServer,
                        item_ids: [itemId],
                        locations: [],
                        quality: targetQuality,
                        force_refresh: false,
                        cache_only: true,
                    });
                    if (seq !== requestSeqRef.current) return;
                    const cachedItem = cached.items[0];
                    const hasAnyCachedRow = cachedItem?.quotes.some(q => q.fetched_at > 0);
                    if (hasAnyCachedRow) {
                        lastQuoteKey.current = key;
                        setResponse(cached);
                        setCooldownRemaining(0);
                    }
                } catch {
                    /* continue to live check */
                }
            }

            if (seq !== requestSeqRef.current) return;

            // Phase 2: Let Rust verify per-mode SQLite freshness and hit AODP live if needed.
            setLoading(forceLive || lastQuoteKey.current !== key);
            try {
                const data = await api.fetchMarketPrices({
                    server: targetServer,
                    item_ids: [itemId],
                    locations: [],
                    quality: targetQuality,
                    force_refresh: forceLive,
                    cache_only: false,
                });
                if (seq !== requestSeqRef.current) return;
                if (data.items.length || lastQuoteKey.current !== key) {
                    lastQuoteKey.current = data.items.length ? key : "";
                    setResponse(data);
                }
                setCooldownRemaining(data.rate_limited ? Math.max(0, data.cooldown_secs || 5) : 0);
            } catch {
                if (seq === requestSeqRef.current && !warm) onNotifyRef.current(priceErrorRef.current);
            } finally {
                if (priceFlight.current === seq) priceFlight.current = null;
                if (seq === requestSeqRef.current) setLoading(false);
            }
        },
        [],
    );

    const loadItemHistory = useCallback(
        async (
            itemId: string,
            targetServer: AlbionServer,
            targetQuality: number,
            days: number,
            timeScale: 1 | 6 | 24,
            forceFetch = false,
        ) => {
            if (!itemId || historyFlight.current === historySeqRef.current) return;
            const cacheKey = `${targetServer}:${itemId}:${targetQuality}:${timeScale}:${days}`;
            if (!forceFetch) {
                const cached = historyCacheRef.current.get(cacheKey);
                if (cached && Date.now() - cached.fetchedAt <= HISTORY_CACHE_TTL_MS) {
                    setHistoryData(cached.data);
                    setHistoryRequested(true);
                    setHistoryLoading(false);
                    return;
                }
            }

            const seq = ++historySeqRef.current;
            historyFlight.current = seq;
            setHistoryRequested(true);
            setHistoryLoading(true);
            try {
                const hist = await api.fetchMarketHistory({
                    server: targetServer,
                    item_id: itemId,
                    locations: [],
                    quality: targetQuality,
                    days,
                    time_scale: timeScale,
                });
                if (seq !== historySeqRef.current) return;
                setHistoryData(hist);
                if (!hist.rate_limited) {
                    const cache = historyCacheRef.current;
                    if (cache.has(cacheKey)) {
                        cache.delete(cacheKey);
                    } else if (cache.size >= MAX_HISTORY_CACHE_ENTRIES) {
                        const oldestKey = cache.keys().next().value;
                        if (oldestKey !== undefined) cache.delete(oldestKey);
                    }
                    cache.set(cacheKey, {
                        fetchedAt: Date.now(),
                        data: hist,
                    });
                }
            } catch {
                if (seq === historySeqRef.current) setHistoryData(null);
            } finally {
                if (historyFlight.current === seq) historyFlight.current = null;
                if (seq === historySeqRef.current) setHistoryLoading(false);
            }
        },
        [],
    );

    // Re-query prices whenever selected item, tier/enchantment, quality, or region changes.
    useLayoutEffect(() => {
        if (!effectiveItemId || subTab !== "prices") return;
        setCooldownRemaining(0);
        setLoading(lastQuoteKey.current !== `${server}:${effectiveItemId}:${effectiveQuality}`);
        const scheduled = requestSeqRef.current;
        const timer = setTimeout(() => {
            if (scheduled !== requestSeqRef.current) return;
            void queryFocusedItem(effectiveItemId, server, effectiveQuality, false);
        }, 0);
        return () => {
            clearTimeout(timer);
            priceFlight.current = null;
            requestSeqRef.current += 1;
        };
    }, [effectiveItemId, server, effectiveQuality, selectionNonce, queryFocusedItem, subTab]);

    const now = useQuoteClock();
    const activeItem =
        response?.server === server
            ? response.items.find(i => i.item_id === effectiveItemId && i.quality === effectiveQuality)
            : undefined;

    const isShowingCurrentItem = Boolean(activeItem && activeItem.item_id === effectiveItemId);

    const isPriceRateLimited = Boolean(isShowingCurrentItem && response?.rate_limited);

    // Invalidate even manual requests made while a cached chart was displayed.
    useLayoutEffect(
        () => () => {
            historySeqRef.current++;
            historyFlight.current = null;
        },
        [historyCacheKey, subTab],
    );

    const allCitiesZero = Boolean(
        isShowingCurrentItem &&
        activeItem &&
        activeItem.quotes.every(q => q.sell_price_min === 0 && q.buy_price_max === 0),
    );

    // Auto-load TradingView price history immediately upon item selection (7D default),
    // with polite 260ms debounce + 15-minute cache + backend request deduplication so rapid
    // item switching never triggers HTTP 429 bursts and never forces a manual button click.
    useLayoutEffect(() => {
        if (!effectiveItemId || subTab !== "prices") return;
        const itemKey = `${server}:${effectiveItemId}:${effectiveQuality}`;
        const sameItem = lastHistoryItemKeyRef.current === itemKey;
        lastHistoryItemKeyRef.current = itemKey;
        if (!sameItem) {
            setHistoryCity("avg");
            setCompareCity("");
        }

        const cached = historyCacheRef.current.get(historyCacheKey);
        if (cached && Date.now() - cached.fetchedAt <= HISTORY_CACHE_TTL_MS) {
            setHistoryData(cached.data);
            setHistoryRequested(true);
            setHistoryLoading(false);
            return;
        }

        setHistoryData(null);
        setHistoryLoading(false);
        setHistoryRequested(false);

        if (isPriceRateLimited) {
            setHistoryRequested(true);
            setHistoryLoading(false);
            return;
        }

        const delayMs = sameItem ? 100 : 260;
        const scheduled = historySeqRef.current;
        const timer = setTimeout(() => {
            if (scheduled !== historySeqRef.current) return;
            void loadItemHistory(
                effectiveItemId,
                server,
                effectiveQuality,
                activeTimeframeMeta.days,
                activeTimeframeMeta.timeScale,
                false,
            );
        }, delayMs);

        return () => {
            clearTimeout(timer);
            historySeqRef.current += 1;
        };
    }, [
        subTab,
        historyCacheKey,
        effectiveItemId,
        server,
        effectiveQuality,
        activeTimeframeMeta.days,
        activeTimeframeMeta.timeScale,
        isPriceRateLimited,
        loadItemHistory,
    ]);

    // Pure countdown timer when AODP returns HTTP 429 (never auto-retries in a loop).
    useEffect(() => {
        if (cooldownRemaining <= 0) return;
        const timer = setTimeout(() => {
            setCooldownRemaining(prev => Math.max(0, prev - 1));
        }, 1_000);
        return () => clearTimeout(timer);
    }, [cooldownRemaining]);

    const selectCatalogItem = useCallback((item: CatalogItem) => {
        selectionSeq.current++;
        const cleanBase = stripEnchantmentFromItemId(item.item_id);
        const parsedEnch = parseEnchantmentFromItemId(item.item_id);
        const supportsQ = item.supports_quality !== false && itemSupportsQuality(cleanBase);
        const ruleMax = maxEnchantmentForItem(cleanBase);
        const maxEnch =
            item.supports_enchantment === false
                ? 0
                : item.max_enchantment !== undefined
                  ? Math.min(ruleMax, item.max_enchantment)
                  : ruleMax;
        const supportsEnch = maxEnch > 0 && itemSupportsEnchantment(cleanBase);

        if (focusedBaseIdRef.current !== cleanBase) {
            setQuality(0);
        }

        setFocusedItem({
            baseId: cleanBase,
            nameEn: item.name_en.replace(/\s+\.[1-4]$/, ""),
            nameEs: item.name_es.replace(/\s+\.[1-4]$/, ""),
            supportsQuality: supportsQ,
            supportsEnchantment: supportsEnch,
            maxEnchantment: maxEnch,
        });
        if (!supportsEnch) {
            setEnchantment(0);
        } else if (parsedEnch > 0) {
            setEnchantment(Math.min(parsedEnch, maxEnch));
        } else {
            setEnchantment(prev => Math.min(prev, maxEnch));
        }
        setSelectionNonce(n => n + 1);
        setSearchQuery("");
        setDropdownOpen(false);
    }, []);

    async function handleTierFilterChange(nextTier: number | null) {
        const seq = ++selectionSeq.current;
        setTierFilter(nextTier);
        if (nextTier === null || !focusedItem) return;
        const candidateId = replaceItemTier(focusedItem.baseId, nextTier);
        if (!candidateId || candidateId === focusedItem.baseId) return;
        try {
            const hit = await api.lookupCatalogItem(candidateId);
            if (seq !== selectionSeq.current || focusedBaseIdRef.current !== focusedItem.baseId) return;
            if (hit) {
                const cleanBase = stripEnchantmentFromItemId(hit.item_id);
                const supportsQ = hit.supports_quality !== false && itemSupportsQuality(cleanBase);
                const ruleMax = maxEnchantmentForItem(cleanBase);
                const maxEnch =
                    hit.supports_enchantment === false
                        ? 0
                        : hit.max_enchantment !== undefined
                          ? Math.min(ruleMax, hit.max_enchantment)
                          : ruleMax;
                const supportsEnch = maxEnch > 0 && itemSupportsEnchantment(cleanBase);
                setFocusedItem({
                    baseId: cleanBase,
                    nameEn: hit.name_en.replace(/\s+\.[1-4]$/, ""),
                    nameEs: hit.name_es.replace(/\s+\.[1-4]$/, ""),
                    supportsQuality: supportsQ,
                    supportsEnchantment: supportsEnch,
                    maxEnchantment: maxEnch,
                });
                if (!supportsEnch) {
                    setEnchantment(0);
                } else {
                    setEnchantment(prev => Math.min(prev, maxEnch));
                }
                setSelectionNonce(n => n + 1);
            } else {
                onNotifyRef.current(
                    isEs
                        ? `Este objeto no está disponible en T${nextTier}.`
                        : `This item does not exist at Tier ${nextTier}.`,
                );
            }
        } catch {
            /* ignore outside Tauri */
        }
    }

    function highlightMatch(index: number) {
        setHighlightIdx(index);
        const menu = dropdownPortalRef.current;
        const row = menu?.children[index];
        if (!menu || !(row instanceof HTMLElement)) return;
        const bottom = row.offsetTop + row.offsetHeight;
        if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
        else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
    }

    async function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setDropdownOpen(true);
            highlightMatch(catalogMatches.length ? (highlightIdx + 1) % catalogMatches.length : 0);
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            setDropdownOpen(true);
            const count = catalogMatches.length;
            highlightMatch(count ? (highlightIdx - 1 + count) % count : 0);
            return;
        }
        if (e.key === "Escape") {
            selectionSeq.current++;
            setDropdownOpen(false);
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            if (e.repeat || e.nativeEvent.isComposing) return;
            const seq = ++selectionSeq.current;
            const trimmed = searchQuery.trim();
            if (!trimmed) {
                if (effectiveItemId) {
                    void queryFocusedItem(effectiveItemId, server, effectiveQuality, false);
                }
                return;
            }

            const matchesFresh =
                lastCatalogQueryRef.current.query === searchQuery && lastCatalogQueryRef.current.tier === tierFilter;
            if (matchesFresh && catalogMatches.length > 0) {
                const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
                if (chosen) {
                    selectCatalogItem(chosen);
                    return;
                }
            }

            try {
                const immediate = await fuzzySearchMarketCatalog(trimmed, tierFilter, 12, language);
                if (seq !== selectionSeq.current) return;
                lastCatalogQueryRef.current = {
                    query: searchQuery,
                    tier: tierFilter,
                };
                setCatalogMatches(immediate);
                setHighlightIdx(0);
                if (immediate[0]) {
                    selectCatalogItem(immediate[0]);
                }
            } catch {
                /* ignore outside Tauri */
            }
        }
    }

    const isCurrentPinned = useMemo(
        () => pinnedItems.some(p => p.itemId === effectiveItemId),
        [pinnedItems, effectiveItemId],
    );

    function togglePinCurrent() {
        if (!focusedItem || !effectiveItemId) return;
        if (isCurrentPinned) {
            setPinnedItems(prev => prev.filter(p => p.itemId !== effectiveItemId));
            return;
        }
        if (pinnedItems.length >= MAX_PINNED_ITEMS) {
            onNotify(
                isEs ? `Máximo ${MAX_PINNED_ITEMS} objetos fijados.` : `Maximum ${MAX_PINNED_ITEMS} pinned items.`,
            );
            return;
        }
        const enchSuffix = effectiveEnchantment > 0 ? ` .${effectiveEnchantment}` : "";
        setPinnedItems(prev => [
            ...prev,
            {
                itemId: effectiveItemId,
                baseId: focusedItem.baseId,
                enchantment: effectiveEnchantment,
                nameEn: `${focusedItem.nameEn}${enchSuffix}`,
                nameEs: `${focusedItem.nameEs}${enchSuffix}`,
                supportsQuality,
                supportsEnchantment,
                maxEnchantment: maxEnchantmentAllowed,
            },
        ]);
    }

    function focusPinnedItem(pinned: PinnedItem) {
        selectionSeq.current++;
        setFocusedItem({
            baseId: pinned.baseId,
            nameEn: pinned.nameEn.replace(/\s+\.[1-4]$/, ""),
            nameEs: pinned.nameEs.replace(/\s+\.[1-4]$/, ""),
            supportsQuality: pinned.supportsQuality,
            supportsEnchantment: pinned.supportsEnchantment,
            maxEnchantment: pinned.maxEnchantment,
        });
        setEnchantment(pinned.supportsEnchantment ? Math.min(pinned.enchantment, pinned.maxEnchantment) : 0);
        setSelectionNonce(n => n + 1);
    }

    function removePinnedItem(itemId: string) {
        setPinnedItems(prev => prev.filter(p => p.itemId !== itemId));
    }

    function handleBackToExplorer() {
        selectionSeq.current++;
        requestSeqRef.current += 1;
        historySeqRef.current += 1;
        setFocusedItem(null);
        lastQuoteKey.current = "";
        setResponse(null);
        setHistoryData(null);
        setHistoryRequested(false);
        setLoading(false);
        setHistoryLoading(false);
        setCooldownRemaining(0);
    }

    useDismissLayer(
        subTab === "prices" && !!focusedItem,
        () => {
            const active = document.activeElement;
            if (active instanceof HTMLElement && active.matches("input, textarea, select")) {
                active.blur();
            }
            handleBackToExplorer();
        },
        false,
    );

    function handleSendToCrafting() {
        if (!focusedItem) return;
        setCraftingInitialItem({
            quality: effectiveQuality >= 1 && effectiveQuality <= 4 ? effectiveQuality : 0,
            baseId: focusedItem.baseId,
            enchantment: effectiveEnchantment,
            nameEn: focusedItem.nameEn,
            nameEs: focusedItem.nameEs,
        });
        setSubTab("crafting");
    }

    const showQualityBadges = supportsQuality && effectiveQuality === 0;

    const activeDisplayName = useMemo(() => {
        if (isShowingCurrentItem && activeItem) {
            const fromResponse = isEs ? activeItem.display_name_es : activeItem.display_name_en;
            if (fromResponse && !isRawAlbionItemId(fromResponse)) {
                return fromResponse;
            }
        }
        if (focusedItem) {
            const baseName = isEs ? focusedItem.nameEs : focusedItem.nameEn;
            if (effectiveEnchantment > 0 && !baseName.endsWith(`.${effectiveEnchantment}`)) {
                return `${baseName} .${effectiveEnchantment}`;
            }
            return baseName;
        }
        return activeItem ? (isEs ? activeItem.display_name_es : activeItem.display_name_en) : "";
    }, [isShowingCurrentItem, activeItem, focusedItem, effectiveEnchantment, isEs]);

    const activeTier = useMemo(
        () => parseItemTier(effectiveItemId || activeItem?.item_id || ""),
        [effectiveItemId, activeItem],
    );

    const nonEmptyWarning = useMemo(() => {
        if (!response?.warning || isPriceRateLimited || allCitiesZero) return null;
        if (response.warning.toLowerCase().includes("sin cotizaciones recientes")) {
            return null;
        }
        return language === "es"
            ? "No se pudieron actualizar todos los precios."
            : "Some prices could not be refreshed.";
    }, [response?.warning, isPriceRateLimited, allCitiesZero, language]);

    const route = premiumResale ? activeItem?.premium_resale : activeItem?.resale;
    const resale = route && now - route.quoted_at * 1000 <= QUOTE_MAX_AGE_MS ? route : null;
    const staleMark = (city: string | null | undefined, ask: boolean) => {
        const quote = activeItem?.quotes.find(q => q.city === city);
        if (!quote || !quoteSide(quote, ask, now).stale) return null;
        return <span className="text-[11px] text-sapphire">{isEs ? "Antiguo" : "Old"}</span>;
    };
    const hasOldQuotes = activeItem?.quotes.some(q => quoteSide(q, true, now).stale || quoteSide(q, false, now).stale);
    const taxLabel = premiumResale ? "Premium 4%" : isEs ? "Sin Premium 8%" : "No Premium 8%";

    const marginPct =
        resale && resale.cost > 0 && Number.isFinite(resale.profit)
            ? ((resale.profit / resale.cost) * 100).toFixed(1)
            : null;
    const marginColor =
        !resale || !resale.profit ? "text-zinc-300" : resale.profit > 0 ? "text-[#52B788]" : "text-crimson";
    const sign = resale && resale.profit > 0 ? "+" : "";

    const autocompletePortal =
        showAutocomplete && dropdownRect
            ? createPortal(
                  <div
                      ref={dropdownPortalRef}
                      onMouseDown={e => e.preventDefault()}
                      style={{
                          position: "fixed",
                          top: dropdownRect.top,
                          left: dropdownRect.left,
                          width: dropdownRect.width,
                          maxHeight: `min(360px, calc(100vh - ${dropdownRect.top + 12}px))`,
                      }}
                      className="wl-modal-surface z-[90] overflow-y-auto overscroll-contain rounded-xl p-1.5"
                  >
                      {catalogMatches.length === 0 ? (
                          <div className="space-y-2.5 px-3 py-3 text-[13px] text-zinc-300">
                              <p>
                                  {tierFilter !== null
                                      ? isEs
                                          ? `Sin resultados en T${tierFilter}.`
                                          : `No matches in T${tierFilter}.`
                                      : isEs
                                        ? "Sin resultados."
                                        : "No matches."}
                              </p>
                              {tierFilter !== null && (
                                  <button
                                      type="button"
                                      onMouseDown={e => e.preventDefault()}
                                      onClick={() => void handleTierFilterChange(null)}
                                      className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                                  >
                                      <span>{t.searchAllTiersHint}</span>
                                  </button>
                              )}
                          </div>
                      ) : (
                          catalogMatches.map((item, idx) => {
                              const ruleMax = maxEnchantmentForItem(item.item_id);
                              const itemMaxEnch =
                                  item.supports_enchantment === false
                                      ? 0
                                      : item.max_enchantment !== undefined
                                        ? Math.min(ruleMax, item.max_enchantment)
                                        : ruleMax;
                              const itemQualOk = item.supports_quality !== false && itemSupportsQuality(item.item_id);
                              const previewEnch =
                                  parseEnchantmentFromItemId(item.item_id) ||
                                  (itemMaxEnch > 0 ? Math.min(effectiveEnchantment, itemMaxEnch) : 0);
                              const previewId = buildEnchantedItemId(item.item_id, previewEnch, itemMaxEnch);
                              const primary = isEs ? item.name_es : item.name_en;
                              const secondary = isEs ? item.name_en : item.name_es;
                              const showSecondary = secondary && secondary !== primary && !isRawAlbionItemId(secondary);
                              const active = idx === highlightIdx;
                              return (
                                  <button
                                      key={item.item_id}
                                      type="button"
                                      onMouseEnter={() => setHighlightIdx(idx)}
                                      onMouseDown={e => e.preventDefault()}
                                      onClick={() => selectCatalogItem(item)}
                                      className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                          active ? "bg-elevated text-zinc-50" : "text-zinc-200 hover:bg-white/[0.05]"
                                      }`}
                                  >
                                      <AlbionItemIcon
                                          itemId={previewId}
                                          quality={itemQualOk && effectiveQuality > 0 ? effectiveQuality : 1}
                                          size={40}
                                          alt={primary}
                                          className="!h-10 !w-10"
                                      />
                                      <div className="min-w-0 flex-1">
                                          <div className="wrap-anywhere text-[14px] leading-snug font-medium">
                                              {primary}
                                          </div>
                                          {showSecondary && (
                                              <div className="mt-0.5 wrap-anywhere text-xs text-zinc-400">
                                                  {secondary}
                                              </div>
                                          )}
                                      </div>
                                      {item.tier > 0 && (
                                          <span className="tabular-nums shrink-0 rounded border border-white/[0.1] bg-canvas px-1.5 py-0.5 text-[11px] font-semibold text-zinc-200">
                                              T{item.tier}
                                          </span>
                                      )}
                                  </button>
                              );
                          })
                      )}
                  </div>,
                  document.body,
              )
            : null;

    return (
        <div className="space-y-4 pb-8 tabular-nums">
            <SubTabBar<MarketSubTab>
                activeTab={subTab}
                onChange={setSubTab}
                tabs={[
                    {
                        id: "prices",
                        label: isEs ? "Precios y reventa" : "Prices & resale",
                        icon: TrendingUp,
                    },
                    {
                        id: "crafting",
                        label: isEs ? "Crafteo" : "Crafting",
                        icon: Hammer,
                    },
                ]}
                right={
                    subTab === "prices" && focusedItem ? (
                        <button
                            type="button"
                            onClick={handleBackToExplorer}
                            className={
                                detailAction + " inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                            }
                        >
                            <ArrowLeft className="h-3.5 w-3.5 text-zinc-400" />
                            <span>{isEs ? "Explorar catálogo" : "Explore catalog"}</span>
                        </button>
                    ) : undefined
                }
            />

            {subTab === "crafting" ? (
                <CraftingCalculator
                    language={language}
                    server={server}
                    initialItem={craftingInitialItem}
                    onNotify={onNotify}
                />
            ) : (
                <>
                    {/* Compact Search & Filter Bar */}
                    <div
                        className={`space-y-2.5 border-b border-white/[0.08] pb-3 ${
                            focusedItem
                                ? "[--color-inset:var(--endurance-glass)] [--color-elevated:var(--endurance-elevated)] [&_[role=combobox]]:bg-(--endurance-glass) [&_button:hover]:text-white [&_button:focus-visible]:outline-ice"
                                : ""
                        }`}
                    >
                        <div className="flex flex-wrap items-center gap-2">
                            <div ref={searchBoxRef} className="relative w-full max-w-[420px] min-w-0 flex-[1_1_360px]">
                                <div ref={searchInputWrapRef} className="relative">
                                    <Search className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 h-4 w-4 text-zinc-400" />
                                    <input
                                        value={searchQuery}
                                        onFocus={() => {
                                            setDropdownOpen(true);
                                            updateDropdownPosition();
                                        }}
                                        onChange={e => {
                                            selectionSeq.current++;
                                            setSearchQuery(e.target.value);
                                            setDropdownOpen(true);
                                        }}
                                        onKeyDown={e => void handleSearchKeyDown(e)}
                                        placeholder={t.searchItemPlaceholder}
                                        aria-label={t.searchItemPlaceholder}
                                        className="wl-input block h-10 w-full min-w-0 rounded-lg pr-10 pl-10 text-sm"
                                    />
                                    {searchQuery && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                selectionSeq.current++;
                                                setSearchQuery("");
                                                setDropdownOpen(false);
                                            }}
                                            aria-label={isEs ? "Limpiar búsqueda" : "Clear search"}
                                            className="absolute top-1/2 right-3 -translate-y-1/2 text-zinc-400 hover:text-zinc-50"
                                        >
                                            <X className="h-4 w-4" />
                                        </button>
                                    )}
                                </div>
                                {autocompletePortal}
                            </div>

                            <div className="flex flex-[1_1_auto] flex-wrap items-center gap-2">
                                <GlassSelect<number | "all">
                                    label={t.tierLabel}
                                    className="min-w-fit grow whitespace-nowrap"
                                    value={tierFilter ?? "all"}
                                    options={[
                                        { value: "all", label: isEs ? "Todos los tiers" : "All tiers" },
                                        ...TIERS.map(value => ({ value, label: `Tier ${value}` })),
                                    ]}
                                    onChange={value => void handleTierFilterChange(value === "all" ? null : value)}
                                />
                                <GlassSelect
                                    label={t.enchantLabel}
                                    className="min-w-fit grow whitespace-nowrap"
                                    value={effectiveEnchantment}
                                    disabled={!supportsEnchantment}
                                    title={!supportsEnchantment ? t.enchantLockedNote : undefined}
                                    options={
                                        supportsEnchantment
                                            ? Array.from({ length: maxEnchantmentAllowed + 1 }, (_, value) => ({
                                                  value,
                                                  label: (isEs ? "Encantamiento" : "Enchantment") + " ." + value,
                                              }))
                                            : [{ value: 0, label: isEs ? "Sin encantamiento" : "No enchantment" }]
                                    }
                                    onChange={setEnchantment}
                                />
                                <GlassSelect
                                    label={t.qualityLabel}
                                    className="min-w-fit grow whitespace-nowrap"
                                    value={effectiveQuality}
                                    disabled={!supportsQuality}
                                    title={!supportsQuality ? t.qualityFixedNote : undefined}
                                    options={(supportsQuality ? QUALITIES : [1]).map(value => ({
                                        value,
                                        label:
                                            value === 0
                                                ? isEs
                                                    ? "Todas las calidades"
                                                    : "All qualities"
                                                : qualityLabel(value, language),
                                    }))}
                                    onChange={setQuality}
                                />
                                {(searchQuery || tierFilter !== null || enchantment !== 0 || quality !== 0) && (
                                    <button
                                        type="button"
                                        className="wl-btn-secondary flex h-10 items-center gap-1.5 rounded-lg px-3 text-xs"
                                        onClick={() => {
                                            selectionSeq.current++;
                                            setSearchQuery("");
                                            setDropdownOpen(false);
                                            setTierFilter(null);
                                            setEnchantment(0);
                                            setQuality(0);
                                        }}
                                    >
                                        <X size={14} />
                                        {isEs ? "Limpiar" : "Clear"}
                                    </button>
                                )}
                            </div>
                            {!focusedItem && (
                                <div
                                    role="tablist"
                                    aria-label={isEs ? "Categorías del catálogo" : "Catalog branches"}
                                    className="flex min-w-0 flex-[1_1_40rem] flex-wrap items-center gap-1.5"
                                >
                                    {pinnedItems.length > 0 && (
                                        <button
                                            type="button"
                                            role="tab"
                                            aria-selected={activeBranch === "pinned"}
                                            onClick={() => setActiveBranch("pinned")}
                                            className={`inline-flex items-center gap-1.5 grow rounded-lg px-2 py-2 text-[12.5px] font-semibold transition-colors ${
                                                activeBranch === "pinned"
                                                    ? "bg-zinc-100 text-zinc-950"
                                                    : "text-zinc-300 hover:bg-elevated hover:text-white"
                                            }`}
                                        >
                                            <Pin className="h-3.5 w-3.5" />
                                            <span>{isEs ? "Fijados" : "Pinned"}</span>
                                            <span
                                                className={`tabular-nums text-[11px] ${
                                                    activeBranch === "pinned" ? "text-zinc-700" : "text-zinc-400"
                                                }`}
                                            >
                                                {pinnedItems.length}
                                            </span>
                                        </button>
                                    )}

                                    {PRIMARY_BRANCHES.map(branch => {
                                        const active = activeBranch === branch.id;
                                        return (
                                            <button
                                                key={branch.id}
                                                type="button"
                                                role="tab"
                                                aria-selected={active}
                                                onClick={() => setActiveBranch(branch.id)}
                                                className={`grow rounded-lg px-2 py-2 text-[12.5px] font-semibold transition-colors ${
                                                    active
                                                        ? "bg-zinc-100 text-zinc-950"
                                                        : "text-zinc-300 hover:bg-elevated hover:text-white"
                                                }`}
                                            >
                                                {isEs ? branch.labelEs : branch.labelEn}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Pinned Items Strip (shown inline when viewing an item) */}
                        {focusedItem && pinnedItems.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.07] pt-2.5">
                                <span className="tabular-nums mr-1 text-[11.5px] font-medium text-zinc-400">
                                    {t.pinnedStripLabel}
                                </span>
                                {pinnedItems.map(item => {
                                    const isFocused = item.itemId === effectiveItemId;
                                    const label = isEs ? item.nameEs : item.nameEn;
                                    return (
                                        <div
                                            key={item.itemId}
                                            className={`endurance-sunlight-hover relative inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border py-0.5 pr-1.5 pl-1 text-[12px] font-medium transition-colors ${
                                                isFocused
                                                    ? "endurance-sunlight-active border-transparent text-ice"
                                                    : "border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:text-white"
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => focusPinnedItem(item)}
                                                className="inline-flex items-center gap-1.5"
                                            >
                                                <AlbionItemIcon
                                                    itemId={item.itemId}
                                                    quality={
                                                        item.supportsQuality && effectiveQuality > 0
                                                            ? effectiveQuality
                                                            : 1
                                                    }
                                                    size={20}
                                                    alt={label}
                                                />
                                                <span className="min-w-0 max-w-64 text-left leading-snug wrap-anywhere">
                                                    {label}
                                                </span>
                                            </button>
                                            <button
                                                type="button"
                                                aria-label={isEs ? `Desfijar ${label}` : `Unpin ${label}`}
                                                onClick={() => removePinnedItem(item.itemId)}
                                                className="text-zinc-400 hover:text-zinc-50"
                                            >
                                                <X className="h-3 w-3" />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Structured Albion Category Navigator (when no item is selected) */}
                    {!focusedItem ? (
                        <div className="space-y-3">
                            {/* Contextual Sub-filters per Branch */}
                            {activeBranch === "weapons" && (
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                    {WEAPON_FAMILIES.map(fam => {
                                        const active = weaponFamily === fam.id;
                                        return (
                                            <button
                                                key={fam.id}
                                                type="button"
                                                onClick={() => setWeaponFamily(fam.id)}
                                                className={`endurance-press endurance-sunlight-hover relative rounded-full border px-4 py-2 text-[13px] font-medium ${
                                                    active
                                                        ? "border-white/20 bg-white/[0.14] font-semibold text-white"
                                                        : "border-transparent bg-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                                }`}
                                            >
                                                {isEs ? fam.labelEs : fam.labelEn}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {activeBranch === "armor" && (
                                <div className="flex flex-wrap items-center justify-center gap-4">
                                    <div className="flex flex-wrap items-center justify-center gap-2">
                                        <span className="mr-1 text-[11.5px] font-medium text-zinc-400">
                                            {isEs ? "Material:" : "Material:"}
                                        </span>
                                        {ARMOR_MATERIALS.map(mat => {
                                            const active = armorMaterial === mat.id;
                                            return (
                                                <button
                                                    key={mat.id}
                                                    type="button"
                                                    onClick={() => setArmorMaterial(mat.id)}
                                                    className={`endurance-press endurance-sunlight-hover relative rounded-full border px-4 py-2 text-[13px] font-medium ${
                                                        active
                                                            ? "border-white/20 bg-white/[0.14] font-semibold text-white"
                                                            : "border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                                    }`}
                                                >
                                                    {isEs ? mat.labelEs : mat.labelEn}
                                                </button>
                                            );
                                        })}
                                    </div>

                                    <div className="flex flex-wrap items-center justify-center gap-2">
                                        <span className="mr-1 text-[11.5px] font-medium text-zinc-400">
                                            {isEs ? "Pieza:" : "Slot:"}
                                        </span>
                                        {ARMOR_SLOTS.map(slot => {
                                            const active = armorSlot === slot.id;
                                            return (
                                                <button
                                                    key={slot.id}
                                                    type="button"
                                                    onClick={() => setArmorSlot(slot.id)}
                                                    className={`endurance-press endurance-sunlight-hover relative rounded-full border px-4 py-2 text-[13px] font-medium ${
                                                        active
                                                            ? "border-white/20 bg-white/[0.14] font-semibold text-white"
                                                            : "border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                                    }`}
                                                >
                                                    {isEs ? slot.labelEs : slot.labelEn}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {activeBranch === "accessories" && (
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                    {ACCESSORY_KINDS.map(acc => {
                                        const active = accessoryKind === acc.id;
                                        return (
                                            <button
                                                key={acc.id}
                                                type="button"
                                                onClick={() => setAccessoryKind(acc.id)}
                                                className={`endurance-press endurance-sunlight-hover relative rounded-full border px-4 py-2 text-[13px] font-medium ${
                                                    active
                                                        ? "border-white/20 bg-white/[0.14] font-semibold text-white"
                                                        : "border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                                }`}
                                            >
                                                {isEs ? acc.labelEs : acc.labelEn}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {activeBranch === "resources" && (
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                    {RESOURCE_KINDS.map(resOpt => {
                                        const active = resourceKind === resOpt.id;
                                        return (
                                            <button
                                                key={resOpt.id}
                                                type="button"
                                                onClick={() => setResourceKind(resOpt.id)}
                                                className={`endurance-press endurance-sunlight-hover relative rounded-full border px-4 py-2 text-[13px] font-medium ${
                                                    active
                                                        ? "border-white/20 bg-white/[0.14] font-semibold text-white"
                                                        : "border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                                }`}
                                            >
                                                {isEs ? resOpt.labelEs : resOpt.labelEn}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {activeBranch === "consumables_tools" && (
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                    {CONSUMABLE_TOOL_KINDS.map(kind => {
                                        const active = consumableKind === kind.id;
                                        return (
                                            <button
                                                key={kind.id}
                                                type="button"
                                                onClick={() => setConsumableKind(kind.id)}
                                                className={`endurance-press endurance-sunlight-hover relative rounded-full border px-4 py-2 text-[13px] font-medium ${
                                                    active
                                                        ? "border-white/20 bg-white/[0.14] font-semibold text-white"
                                                        : "border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                                }`}
                                            >
                                                {isEs ? kind.labelEs : kind.labelEn}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {/* Branch Results Grid */}
                            {activeBranch === "pinned" ? (
                                <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                                    {pinnedItems.map(pinned => {
                                        const label = isEs ? pinned.nameEs : pinned.nameEn;
                                        const tier = parseItemTier(pinned.itemId);
                                        const pinnedSupportsQ =
                                            pinned.supportsQuality && itemSupportsQuality(pinned.itemId);
                                        const tileQuality = pinnedSupportsQ ? effectiveQuality : 1;
                                        const priceQuote = slicePrices[`${server}:${pinned.itemId}:${tileQuality}`];
                                        const cardPrice =
                                            priceQuote && priceQuote.best_sell_price > 0
                                                ? priceQuote.best_sell_price
                                                : priceQuote && priceQuote.best_buy_price > 0
                                                  ? priceQuote.best_buy_price
                                                  : 0;
                                        return (
                                            <div
                                                key={pinned.itemId}
                                                className="group relative flex flex-col items-center rounded-lg px-2 py-3 text-center hover:bg-white/[0.04]"
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => removePinnedItem(pinned.itemId)}
                                                    aria-label={isEs ? `Desfijar ${label}` : `Unpin ${label}`}
                                                    className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-400 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.08] hover:text-zinc-100"
                                                >
                                                    <X className="h-3 w-3" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => focusPinnedItem(pinned)}
                                                    className="flex w-full min-w-0 flex-1 flex-col items-center gap-2"
                                                >
                                                    <div className="relative">
                                                        <AlbionItemIcon
                                                            itemId={pinned.itemId}
                                                            quality={tileQuality > 0 ? tileQuality : 1}
                                                            size={128}
                                                            alt={label}
                                                            className="size-28! border-0! bg-transparent! object-contain xl:size-32!"
                                                        />
                                                        {tier > 0 && (
                                                            <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-canvas px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-200">
                                                                T{tier}
                                                                {pinned.enchantment > 0 ? `.${pinned.enchantment}` : ""}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <span className="w-full flex-1 text-[13.5px] leading-snug wrap-anywhere font-semibold text-zinc-100 group-hover:text-white">
                                                        {label}
                                                    </span>
                                                    <span
                                                        className={`tabular-nums text-[14px] font-semibold leading-none ${
                                                            cardPrice > 0 ? "text-zinc-100" : "text-zinc-400"
                                                        }`}
                                                    >
                                                        {cardPrice > 0 ? (
                                                            <>
                                                                {formatCompactSilver(cardPrice, language)}
                                                                <TileAge price={priceQuote} language={language} />
                                                            </>
                                                        ) : slicePricesLoading && !priceQuote ? (
                                                            "…"
                                                        ) : (
                                                            "—"
                                                        )}
                                                    </span>
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-zinc-400">
                                        <span className="tabular-nums">
                                            {browseLoading
                                                ? isEs
                                                    ? "Cargando catálogo..."
                                                    : "Loading catalog..."
                                                : isEs
                                                  ? `${browseTotal} objetos en el catálogo`
                                                  : `${browseTotal} catalog items`}
                                        </span>
                                        {!supportsEnchantment && (
                                            <span className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400">
                                                <Lock className="h-3 w-3" />
                                                <span>
                                                    {isEs
                                                        ? "Sin encantamiento en esta categoría"
                                                        : "Non-enchantable category"}
                                                </span>
                                            </span>
                                        )}
                                    </div>

                                    {browseLoading && browseItems.length === 0 ? (
                                        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                                            {Array.from({ length: 12 }).map((_, idx) => (
                                                <div
                                                    key={idx}
                                                    className="mx-auto my-9 size-28 xl:size-32 animate-pulse rounded-lg bg-white/[0.04]"
                                                />
                                            ))}
                                        </div>
                                    ) : browseItems.length === 0 ? (
                                        <Panel className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-[13px] text-zinc-400">
                                            <span>
                                                {tierFilter !== null
                                                    ? isEs
                                                        ? `No hay objetos en esta categoría para Tier ${tierFilter}.`
                                                        : `No items in this category at Tier ${tierFilter}.`
                                                    : isEs
                                                      ? "Sin objetos en esta categoría."
                                                      : "No items in this category."}
                                            </span>
                                            {tierFilter !== null && (
                                                <button
                                                    type="button"
                                                    onClick={() => void handleTierFilterChange(null)}
                                                    className="wl-btn-secondary rounded-md px-3 py-1 text-[12px]"
                                                >
                                                    {t.searchAllTiersHint}
                                                </button>
                                            )}
                                        </Panel>
                                    ) : (
                                        <>
                                            <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                                                {browseItems.map(item => {
                                                    const ruleMax = maxEnchantmentForItem(item.item_id);
                                                    const itemMaxEnch =
                                                        item.supports_enchantment === false
                                                            ? 0
                                                            : item.max_enchantment !== undefined
                                                              ? Math.min(ruleMax, item.max_enchantment)
                                                              : ruleMax;
                                                    const appliedEnch =
                                                        itemMaxEnch > 0
                                                            ? Math.min(effectiveEnchantment, itemMaxEnch)
                                                            : 0;
                                                    const previewId = buildEnchantedItemId(
                                                        item.item_id,
                                                        appliedEnch,
                                                        itemMaxEnch,
                                                    );
                                                    const itemSupportsQ =
                                                        item.supports_quality !== false &&
                                                        itemSupportsQuality(previewId);
                                                    const tileQuality = itemSupportsQ ? effectiveQuality : 1;
                                                    const priceKey = `${server}:${previewId}:${tileQuality}`;
                                                    return (
                                                        <CatalogTile
                                                            key={item.item_id}
                                                            item={item}
                                                            language={language}
                                                            previewId={previewId}
                                                            appliedEnch={appliedEnch}
                                                            quality={tileQuality}
                                                            priceQuote={slicePrices[priceKey]}
                                                            slicePricesLoading={
                                                                slicePricesLoading && !slicePrices[priceKey]
                                                            }
                                                            selectCatalogItem={selectCatalogItem}
                                                        />
                                                    );
                                                })}
                                            </div>

                                            {browseHasMore && (
                                                <div className="flex justify-center pt-2">
                                                    <button
                                                        type="button"
                                                        disabled={browseLoadingMore}
                                                        onClick={() => void handleLoadMoreBrowse()}
                                                        className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[12.5px]"
                                                    >
                                                        {browseLoadingMore && (
                                                            <RefreshCw className="h-3.5 w-3.5 animate-spin text-zinc-400" />
                                                        )}
                                                        <span>{isEs ? "Mostrar más" : "Show more"}</span>
                                                        <span className="tabular-nums text-zinc-400">
                                                            ({Math.max(0, browseTotal - browseItems.length)})
                                                        </span>
                                                    </button>
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    ) : (
                        /* Active Item Star Hero + Quotes & Auto-Loaded Interactive Chart */
                        <div key={effectiveItemId} className="space-y-4">
                            {/* Unified Hero Item Card */}
                            <section className="endurance-glass overflow-hidden rounded-xl">
                                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                                    <div className="flex min-w-0 flex-[1_1_360px] items-center gap-3">
                                        <div className="relative flex h-16 w-16 shrink-0 items-center justify-center bg-radial from-white/[0.12] to-transparent to-70% p-1">
                                            <AlbionItemIcon
                                                itemId={effectiveItemId || activeItem?.item_id || ""}
                                                quality={effectiveQuality > 0 ? effectiveQuality : 1}
                                                size={64}
                                                alt={activeDisplayName}
                                                className="!rounded-md !border-0 !bg-transparent"
                                            />
                                        </div>

                                        <div className="min-w-0 space-y-2">
                                            <h3 className="font-display text-xl leading-tight font-semibold wrap-anywhere text-zinc-100 xl:text-2xl">
                                                {activeDisplayName}
                                            </h3>

                                            <div className="flex flex-wrap items-center gap-1.5">
                                                {activeTier > 0 && (
                                                    <span
                                                        className={`tabular-nums inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-bold leading-none ${enchantBadgeTone(
                                                            supportsEnchantment ? effectiveEnchantment : 0,
                                                        )}`}
                                                    >
                                                        T{activeTier}
                                                        {supportsEnchantment && effectiveEnchantment > 0
                                                            ? `.${effectiveEnchantment}`
                                                            : ""}
                                                    </span>
                                                )}

                                                {supportsQuality ? (
                                                    <span
                                                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-semibold leading-none ${
                                                            effectiveQuality > 0
                                                                ? qualityBadgeTone(effectiveQuality)
                                                                : "border-white/[0.12] bg-white/[0.05] text-zinc-200"
                                                        }`}
                                                    >
                                                        {effectiveQuality === 0
                                                            ? isEs
                                                                ? "Todas las calidades"
                                                                : "All qualities"
                                                            : qualityLabel(effectiveQuality, language)}
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[11.5px] text-zinc-400">
                                                        <Lock className="h-3 w-3" />
                                                        <span>{qualityLabel(1, language)}</span>
                                                    </span>
                                                )}

                                                <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[11.5px] font-medium text-zinc-300">
                                                    <Globe className="h-3 w-3 text-zinc-400" />
                                                    <span>{serverLabel(server, language)}</span>
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2">
                                        {isPriceRateLimited && (
                                            <span className="tabular-nums inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2.5 py-1.5 text-[12px] font-medium text-zinc-300">
                                                <Clock className="h-3.5 w-3.5 text-zinc-400" />
                                                <span>
                                                    {t.rateLimitedPill}
                                                    {cooldownRemaining > 0 ? ` (${cooldownRemaining}s)` : ""}
                                                </span>
                                            </span>
                                        )}

                                        <button
                                            type="button"
                                            onClick={handleSendToCrafting}
                                            className={
                                                detailAction +
                                                " inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                                            }
                                        >
                                            <Hammer className="h-3.5 w-3.5 text-zinc-400" />
                                            <span>{isEs ? "Crafteo" : "Craft"}</span>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={togglePinCurrent}
                                            className={`${detailAction} inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] ${
                                                isCurrentPinned ? "endurance-sunlight-active text-ice!" : ""
                                            }`}
                                        >
                                            {isCurrentPinned ? (
                                                <>
                                                    <PinOff className="h-3.5 w-3.5" />
                                                    <span>{t.unpinItemBtn}</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Pin className="h-3.5 w-3.5" />
                                                    <span>{t.pinItemBtn}</span>
                                                </>
                                            )}
                                        </button>

                                        <button
                                            type="button"
                                            disabled={loading || !effectiveItemId}
                                            onClick={() => {
                                                void queryFocusedItem(effectiveItemId, server, effectiveQuality, true);
                                                void loadItemHistory(
                                                    effectiveItemId,
                                                    server,
                                                    effectiveQuality,
                                                    activeTimeframeMeta.days,
                                                    activeTimeframeMeta.timeScale,
                                                    true,
                                                );
                                            }}
                                            className="endurance-press relative border border-white/[0.16] bg-white/[0.10] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] hover:border-ice/35 hover:bg-white/[0.14] hover:text-ice focus-visible:outline-ice disabled:opacity-50 inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px]"
                                        >
                                            <RefreshCw
                                                className={`h-3.5 w-3.5 ${loading ? "motion-safe:animate-spin" : ""}`}
                                            />
                                            <span>{t.forceRefresh}</span>
                                        </button>
                                    </div>
                                </div>

                                {/* Anchored Key Price Highlights Strip */}
                                <div
                                    className={`grid grid-cols-2 divide-y divide-white/[0.07] border-t border-white/[0.08] bg-white/[0.015] motion-safe:transition-opacity duration-350 ease-(--wl-ease) sm:divide-y-0 lg:grid-cols-4 lg:divide-x ${
                                        loading ? "opacity-60" : "opacity-100"
                                    }`}
                                >
                                    {/* Mejor venta */}
                                    <div className="px-5 py-4">
                                        <div className="text-[12px] font-medium text-zinc-400">
                                            {isEs ? "Venta más barata" : "Lowest ask"}
                                        </div>
                                        <div className="font-display tabular-nums mt-1.5 truncate text-2xl font-semibold leading-none tracking-[-0.02em] xl:text-3xl text-zinc-100">
                                            {activeItem && activeItem.cheapest_sell_price > 0
                                                ? formatSilver(activeItem.cheapest_sell_price, language)
                                                : "—"}
                                        </div>
                                        <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-400">
                                            <span className="truncate">{activeItem?.cheapest_sell_city ?? "—"}</span>
                                            {activeItem &&
                                                showQualityBadges &&
                                                (activeItem.cheapest_sell_quality ?? 0) > 0 && (
                                                    <QualityBadge
                                                        quality={activeItem.cheapest_sell_quality ?? 0}
                                                        language={language}
                                                    />
                                                )}
                                            {staleMark(activeItem?.cheapest_sell_city, true)}
                                        </div>
                                    </div>

                                    {/* Mejor compra */}
                                    <div className="px-5 py-4">
                                        <div className="text-[12px] font-medium text-zinc-400">
                                            {isEs ? "Mejor oferta de compra" : "Highest bid"}
                                        </div>
                                        <div className="font-display tabular-nums mt-1.5 truncate text-2xl font-semibold leading-none tracking-[-0.02em] xl:text-3xl text-zinc-100">
                                            {activeItem && activeItem.highest_buy_price > 0
                                                ? formatSilver(activeItem.highest_buy_price, language)
                                                : "—"}
                                        </div>
                                        <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-400">
                                            <span className="truncate">{activeItem?.highest_buy_city ?? "—"}</span>
                                            {activeItem &&
                                                showQualityBadges &&
                                                (activeItem.highest_buy_quality ?? 0) > 0 && (
                                                    <QualityBadge
                                                        quality={activeItem.highest_buy_quality ?? 0}
                                                        language={language}
                                                    />
                                                )}
                                            {staleMark(activeItem?.highest_buy_city, false)}
                                        </div>
                                    </div>

                                    {/* Black Market */}
                                    <div className="px-5 py-4">
                                        <div className="text-[12px] font-medium text-zinc-400">
                                            {isEs ? "Mercado negro" : t.blackMarket}
                                        </div>
                                        <div className="font-display tabular-nums mt-1.5 truncate text-2xl font-semibold leading-none tracking-[-0.02em] xl:text-3xl text-zinc-100">
                                            {activeItem && activeItem.black_market_buy_price > 0
                                                ? formatSilver(activeItem.black_market_buy_price, language)
                                                : "—"}
                                        </div>
                                        <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-400">
                                            <span>{isEs ? "Compra más alta" : "Highest bid"}</span>
                                            {activeItem &&
                                                activeItem.black_market_buy_price > 0 &&
                                                showQualityBadges &&
                                                (activeItem.black_market_buy_quality ?? 0) > 0 && (
                                                    <QualityBadge
                                                        quality={activeItem.black_market_buy_quality ?? 0}
                                                        language={language}
                                                    />
                                                )}
                                            {staleMark("Black Market", false)}
                                        </div>
                                    </div>

                                    {/* The instant-sale route may differ from the all-quality extrema. */}
                                    <div className="min-w-0 px-5 py-4">
                                        <div className="flex items-center justify-between gap-1 text-[12px] font-medium text-zinc-400">
                                            <span>{isEs ? "Margen neto" : "Net margin"}</span>
                                            <button
                                                type="button"
                                                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                                    premiumResale
                                                        ? "border-ice/35 bg-ice/[0.14] text-ice"
                                                        : "border-white/[0.10] bg-white/[0.05] text-zinc-200 hover:border-white/[0.18] hover:text-white"
                                                }`}
                                                title={
                                                    isEs
                                                        ? "Cambiar impuesto · Venta instantánea sin comisión de orden"
                                                        : "Toggle tax · Instant sale with no setup fee"
                                                }
                                                aria-label={(isEs ? "Impuesto · " : "Tax · ") + taxLabel}
                                                aria-pressed={premiumResale}
                                                onClick={() => setPremiumResale(value => !value)}
                                            >
                                                {taxLabel}
                                            </button>
                                        </div>
                                        <div
                                            className={`font-display tabular-nums mt-1.5 truncate text-2xl font-semibold leading-none tracking-[-0.02em] xl:text-3xl ${marginColor}`}
                                        >
                                            {resale ? sign + formatSilver(resale.profit, language) : "—"}
                                        </div>
                                        <div
                                            className="tabular-nums mt-1.5 truncate text-[12px] text-zinc-400"
                                            title={
                                                resale
                                                    ? `${resale.from} → ${resale.to} · Q${resale.quality} · ${formatSilver(resale.cost, language)}`
                                                    : undefined
                                            }
                                        >
                                            {resale && marginPct ? (
                                                <>
                                                    <span className={`font-semibold ${marginColor}`}>
                                                        {sign}
                                                        {marginPct}%
                                                    </span>
                                                    {" · "}
                                                    {resale.from} → {resale.to} · Q{resale.quality}
                                                </>
                                            ) : hasOldQuotes ? (
                                                isEs ? (
                                                    "Sin cruce reciente"
                                                ) : (
                                                    "No recent match"
                                                )
                                            ) : (
                                                "—"
                                            )}
                                        </div>
                                        <div className="mt-1 text-[11px] text-slate-300">
                                            {isEs ? "Venta instantánea · Orden 0%" : "Instant sale · Setup 0%"}
                                        </div>
                                    </div>
                                </div>
                            </section>

                            {/* Quotes Table + Auto-Loaded Interactive Price History Chart */}
                            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                                {/* City Quotes */}
                                <section className="endurance-glass min-w-0 overflow-hidden rounded-xl">
                                    <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
                                        <div className="flex items-center gap-2.5">
                                            <h3 className="font-display text-[15px] font-semibold tracking-tight text-zinc-50">
                                                {isEs ? "Precios por ciudad" : "Quotes by city"}
                                            </h3>
                                            {loading && (
                                                <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[11.5px] font-medium text-zinc-200">
                                                    <RefreshCw className="h-3 w-3 motion-safe:animate-spin text-zinc-400" />
                                                    <span>{isEs ? "Actualizando..." : "Updating..."}</span>
                                                </span>
                                            )}
                                        </div>
                                        <span className="text-[12px] font-medium text-zinc-400">
                                            {isEs ? "En plata" : "In silver"}
                                        </span>
                                    </div>

                                    <div className="px-5 py-3">
                                        {nonEmptyWarning && (
                                            <div className="mb-3 flex items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3.5 py-2 text-[12.5px] text-zinc-300">
                                                <Info className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                                <span>{nonEmptyWarning}</span>
                                            </div>
                                        )}

                                        {!activeItem ? (
                                            <div className="flex items-center justify-center py-5 text-[13px] text-zinc-300">
                                                <RefreshCw className="mr-2 h-4 w-4 motion-safe:animate-spin text-zinc-400" />
                                                {isEs ? "Consultando precios..." : "Fetching prices..."}
                                            </div>
                                        ) : allCitiesZero && !loading ? (
                                            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                                                <p className="text-sm text-zinc-300">
                                                    {isEs
                                                        ? "Sin precios recientes. Prueba otra variante del objeto."
                                                        : "No recent prices. Try a different item variant."}
                                                </p>
                                                <button
                                                    type="button"
                                                    disabled={loading || !effectiveItemId}
                                                    onClick={() => {
                                                        void queryFocusedItem(
                                                            effectiveItemId,
                                                            server,
                                                            effectiveQuality,
                                                            true,
                                                        );
                                                        void loadItemHistory(
                                                            effectiveItemId,
                                                            server,
                                                            effectiveQuality,
                                                            activeTimeframeMeta.days,
                                                            activeTimeframeMeta.timeScale,
                                                            true,
                                                        );
                                                    }}
                                                    className={
                                                        detailAction +
                                                        " inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[12.5px]"
                                                    }
                                                >
                                                    <RefreshCw
                                                        className={`h-3.5 w-3.5 text-zinc-300 ${loading ? "motion-safe:animate-spin" : ""}`}
                                                    />
                                                    <span>{isEs ? "Actualizar" : "Refresh"}</span>
                                                </button>
                                            </div>
                                        ) : (
                                            <div className="overflow-x-auto">
                                                {hasOldQuotes && (
                                                    <p className="px-2 pt-2 text-[11px] text-sapphire">
                                                        {isEs
                                                            ? "La reventa excluye precios de más de 24 h o sin fecha válida."
                                                            : "Resale excludes quotes older than 24 h or without a valid date."}
                                                    </p>
                                                )}
                                                <table className="w-full table-auto text-left text-[13px]">
                                                    <thead>
                                                        <tr className="border-b border-white/[0.09] text-[12px] font-medium text-zinc-400">
                                                            <th className="whitespace-nowrap py-2 pr-3 pl-2">
                                                                {isEs ? "Ciudad" : "City"}
                                                            </th>
                                                            <th className="whitespace-nowrap px-3 py-2 text-right">
                                                                {isEs ? "Venta más barata" : "Lowest ask"}
                                                            </th>
                                                            <th className="whitespace-nowrap px-3 py-2 text-right">
                                                                {isEs ? "Compra más alta" : "Highest bid"}
                                                            </th>
                                                        </tr>
                                                    </thead>
                                                    <tbody
                                                        className={`divide-y divide-white/[0.06] motion-safe:transition-opacity duration-350 ease-(--wl-ease) ${
                                                            loading ? "opacity-55" : "opacity-100"
                                                        }`}
                                                    >
                                                        {activeItem.quotes
                                                            .filter(q => q.sell_price_min > 0 || q.buy_price_max > 0)
                                                            .map(q => {
                                                                const hasPrice =
                                                                    q.sell_price_min > 0 || q.buy_price_max > 0;
                                                                const isBestSell =
                                                                    q.sell_price_min > 0 &&
                                                                    q.city === activeItem.cheapest_sell_city;
                                                                const isBM = q.city === "Black Market";
                                                                const sellQ = q.sell_quality || q.quality;
                                                                const buyQ = q.buy_quality || q.quality;
                                                                return (
                                                                    <tr
                                                                        key={q.city}
                                                                        className={`transition-colors ${
                                                                            !hasPrice
                                                                                ? "opacity-40 hover:opacity-70"
                                                                                : isBestSell
                                                                                  ? "bg-white/[0.06] hover:bg-white/[0.09]"
                                                                                  : "hover:bg-white/[0.05]"
                                                                        }`}
                                                                    >
                                                                        <td className="whitespace-nowrap py-2.5 pr-3 pl-2">
                                                                            <div className="flex items-center gap-2">
                                                                                <span
                                                                                    className={`font-medium ${
                                                                                        hasPrice
                                                                                            ? "text-zinc-50"
                                                                                            : "text-zinc-400"
                                                                                    }`}
                                                                                >
                                                                                    {isEs && isBM
                                                                                        ? "Mercado negro"
                                                                                        : q.city}
                                                                                </span>
                                                                            </div>
                                                                        </td>
                                                                        <td
                                                                            className={`tabular-nums whitespace-nowrap px-3 py-2.5 text-right ${
                                                                                isBestSell
                                                                                    ? "font-bold text-white"
                                                                                    : hasPrice
                                                                                      ? "font-medium text-zinc-200"
                                                                                      : "text-zinc-400"
                                                                            }`}
                                                                        >
                                                                            {q.sell_price_min > 0 ? (
                                                                                <span className="inline-flex items-center justify-end gap-1.5">
                                                                                    {showQualityBadges &&
                                                                                        activeItem.supports_quality && (
                                                                                            <QualityBadge
                                                                                                quality={sellQ}
                                                                                                language={language}
                                                                                            />
                                                                                        )}
                                                                                    <span>
                                                                                        {formatSilver(
                                                                                            q.sell_price_min,
                                                                                            language,
                                                                                        )}
                                                                                    </span>
                                                                                </span>
                                                                            ) : (
                                                                                <span>—</span>
                                                                            )}
                                                                            <QuoteAge
                                                                                side={quoteSide(q, true, now)}
                                                                                language={language}
                                                                            />
                                                                        </td>
                                                                        <td
                                                                            className={`tabular-nums whitespace-nowrap px-3 py-2.5 text-right ${
                                                                                isBM && q.buy_price_max > 0
                                                                                    ? "font-bold text-zinc-100"
                                                                                    : hasPrice
                                                                                      ? "font-medium text-zinc-200"
                                                                                      : "text-zinc-400"
                                                                            }`}
                                                                        >
                                                                            {q.buy_price_max > 0 ? (
                                                                                <span className="inline-flex items-center justify-end gap-1.5">
                                                                                    {showQualityBadges &&
                                                                                        activeItem.supports_quality && (
                                                                                            <QualityBadge
                                                                                                quality={buyQ}
                                                                                                language={language}
                                                                                            />
                                                                                        )}
                                                                                    <span>
                                                                                        {formatSilver(
                                                                                            q.buy_price_max,
                                                                                            language,
                                                                                        )}
                                                                                    </span>
                                                                                </span>
                                                                            ) : (
                                                                                <span>—</span>
                                                                            )}
                                                                            <QuoteAge
                                                                                side={quoteSide(q, false, now)}
                                                                                language={language}
                                                                            />
                                                                        </td>
                                                                    </tr>
                                                                );
                                                            })}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                </section>

                                {/* Auto-Loaded Interactive Price History Chart */}
                                <section
                                    className="endurance-glass min-w-0 overflow-hidden rounded-xl
                    [--color-canvas:transparent] [--color-inset:var(--endurance-glass)] [--color-elevated:var(--endurance-elevated)]
                    [&_h3]:font-display [&_button:hover]:bg-white/[0.07] [&_button:hover]:text-white
                    [&_:focus-visible]:outline-ice [&_button.bg-zinc-100]:bg-white/[0.12] [&_button.bg-zinc-100]:text-ice
                    [&_button.bg-zinc-100]:[box-shadow:var(--endurance-ice-rim)]"
                                >
                                    <MarketPriceChart
                                        language={language}
                                        timeframe={historyTimeframe}
                                        onChangeTimeframe={setHistoryTimeframe}
                                        selectedCity={historyCity}
                                        onChangeCity={setHistoryCity}
                                        compareCity={compareCity}
                                        onChangeCompareCity={setCompareCity}
                                        historyData={historyData}
                                        loading={historyLoading}
                                        requested={historyRequested}
                                        onLoadHistory={() =>
                                            void loadItemHistory(
                                                effectiveItemId,
                                                server,
                                                effectiveQuality,
                                                activeTimeframeMeta.days,
                                                activeTimeframeMeta.timeScale,
                                                true,
                                            )
                                        }
                                    />
                                </section>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
