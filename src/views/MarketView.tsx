import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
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
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import {
  CraftingCalculator,
  type CraftingInitialItem,
} from "../components/CraftingCalculator";
import {
  MarketPriceChart,
  TIMEFRAME_OPTIONS,
  type MarketTimeframe,
} from "../components/MarketPriceChart";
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
import {
  formatCompactSilver,
  formatHumanTimestamp,
  formatSilver,
  qualityLabel,
  qualityShortLabel,
  sanitizeUserMessage,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import { api } from "../lib/tauri";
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
} from "../types/pandora";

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

const TIERS = [4, 5, 6, 7, 8] as const;
const QUALITIES = [0, 1, 2, 3, 4, 5] as const;
const MAX_PINNED_ITEMS = 6;
const HISTORY_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_HISTORY_CACHE_ENTRIES = 60;
const MAX_SLICE_PRICE_CACHE_ENTRIES = 400;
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

function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function searchMatchGroup(
  item: CatalogItem,
  normQuery: string,
  language: Language,
): number {
  if (!normQuery) return 2;
  const primary = normalizeSearchText(
    language === "es" ? item.name_es : item.name_en,
  );
  const secondary = normalizeSearchText(
    language === "es" ? item.name_en : item.name_es,
  );
  const idNorm = normalizeSearchText(item.item_id);

  if (
    primary === normQuery ||
    secondary === normQuery ||
    idNorm === normQuery
  ) {
    return 0;
  }
  if (
    primary.startsWith(normQuery) ||
    secondary.startsWith(normQuery) ||
    idNorm.startsWith(normQuery)
  ) {
    return 1;
  }
  return 2;
}

function sortCatalogMatchesByTier(
  matches: CatalogItem[],
  query: string,
  language: Language,
): CatalogItem[] {
  const normQuery = normalizeSearchText(query);
  return [...matches].sort((a, b) => {
    const groupDiff =
      searchMatchGroup(a, normQuery, language) -
      searchMatchGroup(b, normQuery, language);
    if (groupDiff !== 0) return groupDiff;

    const tierA = a.tier > 0 ? a.tier : parseItemTier(a.item_id);
    const tierB = b.tier > 0 ? b.tier : parseItemTier(b.item_id);
    const ordTierA = tierA > 0 ? tierA : 99;
    const ordTierB = tierB > 0 ? tierB : 99;
    if (ordTierA !== ordTierB) return ordTierA - ordTierB;

    const nameA = (language === "es" ? a.name_es : a.name_en).trim();
    const nameB = (language === "es" ? b.name_es : b.name_en).trim();
    const alphaDiff = nameA.localeCompare(nameB, language);
    if (alphaDiff !== 0) return alphaDiff;

    return (
      parseEnchantmentFromItemId(a.item_id) -
      parseEnchantmentFromItemId(b.item_id)
    );
  });
}

function compactCatalogTileName(raw: string, language: Language): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (language === "es") {
    return clean
      .replace(
        /\s+del\s+(principiante|novato|jornalero|adepto|experto|maestro|gran maestro|anciano)$/i,
        "",
      )
      .replace(/\s+de\s+principiante$/i, "")
      .trim();
  }
  return clean
    .replace(
      /^(Beginner's|Novice's|Journeyman's|Adept's|Expert's|Master's|Grandmaster's|Elder's)\s+/i,
      "",
    )
    .trim();
}

function enchantBadgeTone(enchant: number): string {
  switch (enchant) {
    case 4:
      return "border-[#D4B475]/35 bg-[#D4B475]/10 text-[#D4B475]";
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
      return "border-[#D4B475]/35 bg-[#D4B475]/10 text-[#D4B475]";
    case 4:
    case 3:
    case 2:
      return "border-white/[0.14] bg-white/[0.06] text-zinc-200";
    default:
      return "border-white/[0.09] bg-white/[0.04] text-zinc-400";
  }
}

function QualityBadge({
  quality,
  language,
}: {
  quality: number;
  language: Language;
}) {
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

function isValidQuoteDate(date: string | undefined): boolean {
  return Boolean(date && date.trim() && !date.startsWith("0001"));
}

function resolveBestQuoteDate(sellDate: string, buyDate: string): string {
  if (isValidQuoteDate(sellDate) && isValidQuoteDate(buyDate)) {
    return sellDate >= buyDate ? sellDate : buyDate;
  }
  if (isValidQuoteDate(sellDate)) return sellDate;
  if (isValidQuoteDate(buyDate)) return buyDate;
  return "";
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
  priceQuote,
  slicePricesLoading,
  selectCatalogItem,
}: {
  item: CatalogItem;
  language: Language;
  previewId: string;
  appliedEnch: number;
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
  const displayCity =
    sellPrice > 0 ? priceQuote?.best_sell_city : priceQuote?.best_buy_city;

  return (
    <button
      type="button"
      onClick={() => selectCatalogItem(item)}
      title={
        displayPrice > 0
          ? `${fullName} · ${formatSilver(displayPrice, language)} ${isEs ? "plata" : "silver"}${displayCity ? ` (${displayCity})` : ""}`
          : fullName
      }
      className="wl-defer [contain-intrinsic-block-size:auto_156px] group flex flex-col items-center gap-2 rounded-lg border border-white/[0.07] bg-[#111113] p-3.5 text-center hover:border-white/[0.22] hover:bg-[#161619]"
    >
      <div className="relative wl-slide group-hover:scale-[1.06]">
        <AlbionItemIcon
          itemId={previewId}
          size={72}
          alt={shortLabel}
          className="!h-16 !w-16 xl:!h-[72px] xl:!w-[72px]"
        />
        {item.tier > 0 && (
          <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-[#09090B] px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-200">
            T{item.tier}
            {appliedEnch > 0 ? `.${appliedEnch}` : ""}
          </span>
        )}
      </div>
      <span className="line-clamp-1 w-full text-[13.5px] font-medium text-zinc-200 transition-colors group-hover:text-white">
        {shortLabel}
      </span>
      <div className="flex h-5 items-center justify-center">
        {displayPrice > 0 ? (
          <span
            className={`tabular-nums text-[14px] font-semibold leading-none ${
              sellPrice > 0 ? "text-[#D4B475]" : "text-zinc-400"
            }`}
          >
            {formatCompactSilver(displayPrice, language)}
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

  const [subTab, setSubTab] = useState<MarketSubTab>("prices");
  const [craftingInitialItem, setCraftingInitialItem] =
    useState<CraftingInitialItem | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [enchantment, setEnchantment] = useState<number>(0);
  // Default Quality = 0 ("Todas" / All qualities) so gear immediately shows real multi-city prices.
  const [quality, setQuality] = useState<number>(0);
  const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(
    recentStatus,
  );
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

  const [browseItems, setBrowseItems] = useState<CatalogItem[]>(
    landingPage?.items ?? [],
  );
  const [browseTotal, setBrowseTotal] = useState<number>(
    landingPage?.total ?? 0,
  );
  const [browseHasMore, setBrowseHasMore] = useState<boolean>(
    landingPage?.has_more ?? false,
  );
  const [browseMaxEnchant, setBrowseMaxEnchant] = useState<number>(
    landingPage?.max_enchantment ?? 4,
  );
  const [browseLoading, setBrowseLoading] = useState(!landingPage);
  const [browseLoadingMore, setBrowseLoadingMore] = useState<boolean>(false);
  const browseSeqRef = useRef(0);
  const loadedBrowseKey = useRef<string | null>(null);
  const browseItemsRef = useRef(browseItems);
  browseItemsRef.current = browseItems;

  // Lightweight visible-slice prices keyed by `${server}:${effectiveItemId}`
  const [slicePrices, setSlicePrices] =
    useState<Record<string, CatalogSlicePriceQuote>>(recentPrices);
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
  const [historyTimeframe, setHistoryTimeframe] =
    useState<MarketTimeframe>("7D");
  const [historyCity, setHistoryCity] = useState<string>("avg");
  const [compareCity, setCompareCity] = useState<string>("");
  const [historyData, setHistoryData] = useState<MarketHistoryResponse | null>(
    null,
  );

  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchInputWrapRef = useRef<HTMLDivElement>(null);
  const dropdownPortalRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const historyCacheRef = useRef<Map<string, HistoryCacheEntry>>(new Map());
  const lastHistoryItemKeyRef = useRef<string>("");
  const focusedBaseIdRef = useRef<string | null>(null);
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
    if (!recentStatus)
      api
        .getMarketCatalogStatus()
        .then((st) => {
          if (active) {
            recentStatus = st;
            setCatalogStatus(st);
          }
        })
        .catch(() => {
          /* ignore outside Tauri */
        });
    api
      .ensureMarketCatalog(false)
      .then((st) => {
        if (active) {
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

  useEffect(() => {
    if (!searchQuery.trim()) {
      setCatalogMatches([]);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api
        .searchMarketCatalog(searchQuery, tierFilter, 12)
        .then((matches) => {
          if (!active) return;
          lastCatalogQueryRef.current = {
            query: searchQuery,
            tier: tierFilter,
          };
          setCatalogMatches(
            sortCatalogMatchesByTier(matches, searchQuery, language),
          );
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
  }, [searchQuery, tierFilter, catalogStatus?.total_items, language]);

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
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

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
  }, [
    activeBranch,
    weaponFamily,
    armorMaterial,
    armorSlot,
    accessoryKind,
    resourceKind,
    consumableKind,
  ]);

  // Browse verified real items from the loaded Rust catalog whenever branch/filters/tier/catalog change
  useEffect(() => {
    if (!activeBrowseParams || subTab !== "prices") return;
    const seq = ++browseSeqRef.current;
    const landing =
      activeBrowseParams.branch === "weapons" &&
      activeBrowseParams.sub_filter === "all" &&
      tierFilter === null;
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
    api
      .browseMarketCatalog({
        branch: activeBrowseParams.branch,
        sub_filter: activeBrowseParams.sub_filter,
        slot_filter: activeBrowseParams.slot_filter,
        tier: tierFilter,
        offset: 0,
        limit: BROWSE_PAGE_SIZE,
      })
      .then((res) => {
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
        const items = keepPages
          ? [...res.items, ...prior.slice(res.items.length, res.total)]
          : res.items;
        startTransition(() => {
          setBrowseItems(items);
          setBrowseTotal(res.total);
          setBrowseHasMore(items.length < res.total);
          setBrowseMaxEnchant(res.max_enchantment);
        });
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
        if (seq === browseSeqRef.current)
          startTransition(() => setBrowseLoading(false));
      });
    return () => {
      browseSeqRef.current++;
    };
  }, [activeBrowseParams, tierFilter, catalogStatus?.total_items, subTab]);

  async function handleLoadMoreBrowse() {
    if (!activeBrowseParams || browseLoadingMore || !browseHasMore) return;
    const seq = browseSeqRef.current;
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
      setBrowseItems((prev) => {
        const seen = new Set(prev.map((i) => i.item_id));
        const additions = res.items.filter((i) => !seen.has(i.item_id));
        return [...prev, ...additions];
      });
      setBrowseTotal(res.total);
      setBrowseHasMore(res.has_more);
    } catch {
      /* ignore */
    } finally {
      setBrowseLoadingMore(false);
    }
  }

  const maxEnchantmentAllowed = useMemo(() => {
    if (focusedItem) {
      const ruleMax = maxEnchantmentForItem(focusedItem.baseId);
      if (!focusedItem.supportsEnchantment || ruleMax === 0) return 0;
      return Math.min(ruleMax, focusedItem.maxEnchantment);
    }
    if (activeBranch === "pinned") {
      return Math.max(
        0,
        ...pinnedItems.map((p) =>
          p.supportsEnchantment ? p.maxEnchantment : 0,
        ),
      );
    }
    return browseMaxEnchant;
  }, [focusedItem, activeBranch, pinnedItems, browseMaxEnchant]);

  const supportsEnchantment = maxEnchantmentAllowed > 0;

  const effectiveEnchantment = supportsEnchantment
    ? Math.min(enchantment, maxEnchantmentAllowed)
    : 0;

  const effectiveItemId = useMemo(() => {
    if (!focusedItem) return "";
    return buildEnchantedItemId(
      focusedItem.baseId,
      effectiveEnchantment,
      maxEnchantmentAllowed,
    );
  }, [focusedItem, effectiveEnchantment, maxEnchantmentAllowed]);

  const supportsQuality = useMemo(() => {
    if (!focusedItem || !effectiveItemId) return true;
    return focusedItem.supportsQuality && itemSupportsQuality(effectiveItemId);
  }, [focusedItem, effectiveItemId]);

  const effectiveQuality = supportsQuality ? quality : 1;

  // Compute effective item IDs for the currently visible catalog items (active server + tier/enchant)
  const visibleSliceItemIds = useMemo(() => {
    if (subTab !== "prices" || focusedItem) return [];
    const allIds =
      activeBranch === "pinned"
        ? pinnedItems.map((p) => p.itemId)
        : browseItems.map((item) => {
            const ruleMax = maxEnchantmentForItem(item.item_id);
            const itemMaxEnch =
              item.supports_enchantment === false
                ? 0
                : item.max_enchantment !== undefined
                  ? Math.min(ruleMax, item.max_enchantment)
                  : ruleMax;
            const appliedEnch =
              itemMaxEnch > 0 ? Math.min(effectiveEnchantment, itemMaxEnch) : 0;
            return buildEnchantedItemId(item.item_id, appliedEnch, itemMaxEnch);
          });
    return allIds;
  }, [
    subTab,
    focusedItem,
    activeBranch,
    pinnedItems,
    browseItems,
    effectiveEnchantment,
    server,
  ]);

  // Revalidate visible quotes once per visit. New pages request only missing IDs.
  useEffect(() => {
    revalidated.current.clear();
  }, []);

  useEffect(() => {
    const ids = visibleSliceItemIds
      .filter(
        (id) =>
          !revalidated.current.has(id) ||
          !(`${server}:${id}` in slicePricesRef.current),
      )
      .slice(0, BROWSE_PAGE_SIZE);
    if (!ids.length) {
      setSlicePricesLoading(false);
      return;
    }
    const seq = ++slicePriceSeqRef.current;
    const targetServer = server;

    // The local read is only needed on a cold start.
    if (ids.some((id) => !slicePricesRef.current[`${server}:${id}`]))
      api
        .fetchCatalogSlicePrices({
          server: targetServer,
          item_ids: ids,
          cache_only: true,
        })
        .then((res) => {
          if (seq !== slicePriceSeqRef.current) return;
          if (res.quotes.length === 0) return;
          setSlicePrices((prev) => {
            const next = { ...prev };
            for (const q of res.quotes) {
              if (
                !prev[`${targetServer}:${q.item_id}`] &&
                (q.best_sell_price > 0 || q.best_buy_price > 0)
              ) {
                next[`${targetServer}:${q.item_id}`] = q;
              }
            }
            return next;
          });
        })
        .catch(() => {
          /* ignore outside desktop runtime */
        });

    // Phase 2: Polite 160ms debounce -> 1 single batched live request for stale/uncached slice items
    setSlicePricesLoading(
      ids.some((id) => !slicePricesRef.current[`${server}:${id}`]),
    );
    const timer = setTimeout(() => {
      api
        .fetchCatalogSlicePrices({
          server: targetServer,
          item_ids: ids,
          cache_only: false,
        })
        .then((res) => {
          if (seq !== slicePriceSeqRef.current) return;
          ids.forEach((id) => revalidated.current.add(id));
          setSlicePrices((prev) => {
            const next = { ...prev };
            for (const q of res.quotes) {
              next[`${targetServer}:${q.item_id}`] = q;
            }
            const keys = Object.keys(next);
            if (keys.length > MAX_SLICE_PRICE_CACHE_ENTRIES) {
              const excess = keys.length - MAX_SLICE_PRICE_CACHE_ENTRIES;
              for (let i = 0; i < excess; i += 1) {
                delete next[keys[i]];
              }
            }
            return next;
          });
        })
        .catch(() => {
          /* ignore outside desktop runtime */
        })
        .finally(() => {
          if (seq === slicePriceSeqRef.current) {
            setSlicePricesLoading(false);
          }
        });
    }, 160);

    return () => {
      clearTimeout(timer);
      slicePriceSeqRef.current += 1;
    };
  }, [visibleSliceItemIds, server]);

  const activeTimeframeMeta = useMemo(
    () =>
      TIMEFRAME_OPTIONS.find((tf) => tf.id === historyTimeframe) ??
      TIMEFRAME_OPTIONS[1],
    [historyTimeframe],
  );

  const historyCacheKey = useMemo(
    () =>
      `${server}:${effectiveItemId}:${effectiveQuality}:${activeTimeframeMeta.timeScale}:${activeTimeframeMeta.days}`,
    [
      server,
      effectiveItemId,
      effectiveQuality,
      activeTimeframeMeta.timeScale,
      activeTimeframeMeta.days,
    ],
  );

  const lastQuoteKey = useRef("");
  const queryFocusedItem = useCallback(
    async (
      itemId: string,
      targetServer: AlbionServer,
      targetQuality: number,
      forceLive: boolean,
    ) => {
      if (!itemId) {
        requestSeqRef.current += 1;
        setLoading(false);
        lastQuoteKey.current = "";
        setResponse(null);
        setHistoryData(null);
        setCooldownRemaining(0);
        return;
      }

      const seq = ++requestSeqRef.current;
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
          const hasAnyCachedRow = cachedItem?.quotes.some(
            (q) => q.fetched_at > 0,
          );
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
          startTransition(() => setResponse(data));
        }
        setCooldownRemaining(
          data.rate_limited ? Math.max(0, data.cooldown_secs || 5) : 0,
        );
      } catch (err) {
        if (seq === requestSeqRef.current && !warm)
          onNotifyRef.current(String(err));
      } finally {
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
      if (!itemId) return;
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
        if (seq === historySeqRef.current) setHistoryLoading(false);
      }
    },
    [],
  );

  // Re-query prices whenever selected item, tier/enchantment, quality, or region changes.
  useEffect(() => {
    if (!effectiveItemId) return;
    setCooldownRemaining(0);
    const timer = setTimeout(() => {
      void queryFocusedItem(effectiveItemId, server, effectiveQuality, false);
    }, 0);
    return () => {
      clearTimeout(timer);
      requestSeqRef.current += 1;
    };
  }, [
    effectiveItemId,
    server,
    effectiveQuality,
    selectionNonce,
    queryFocusedItem,
  ]);

  const activeItem = useMemo(() => {
    if (!response || response.items.length === 0) return null;
    return (
      response.items.find((i) => i.item_id === effectiveItemId) ??
      response.items[0]
    );
  }, [response, effectiveItemId]);

  const isShowingCurrentItem = Boolean(
    activeItem && activeItem.item_id === effectiveItemId,
  );

  const isPriceRateLimited = Boolean(response?.rate_limited);

  const allCitiesZero = Boolean(
    isShowingCurrentItem &&
    activeItem &&
    activeItem.quotes.every(
      (q) => q.sell_price_min === 0 && q.buy_price_max === 0,
    ),
  );

  // Auto-load TradingView price history immediately upon item selection (7D default),
  // with polite 260ms debounce + 15-minute cache + backend request deduplication so rapid
  // item switching never triggers HTTP 429 bursts and never forces a manual button click.
  useEffect(() => {
    if (!effectiveItemId || subTab !== "prices") return;
    const itemKey = `${server}:${effectiveItemId}:${effectiveQuality}`;
    const sameItem = lastHistoryItemKeyRef.current === itemKey;
    lastHistoryItemKeyRef.current = itemKey;

    const cached = historyCacheRef.current.get(historyCacheKey);
    if (cached && Date.now() - cached.fetchedAt <= HISTORY_CACHE_TTL_MS) {
      setHistoryData(cached.data);
      setHistoryRequested(true);
      setHistoryLoading(false);
      if (!sameItem) setHistoryCity("avg");
      return;
    }

    if (!sameItem) {
      setHistoryData(null);
      setHistoryRequested(false);
      setHistoryCity("avg");
      setCompareCity("");
    }

    if (isPriceRateLimited) {
      setHistoryRequested(true);
      setHistoryLoading(false);
      return;
    }

    const delayMs = sameItem ? 100 : 260;
    const timer = setTimeout(() => {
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
      setCooldownRemaining((prev) => Math.max(0, prev - 1));
    }, 1_000);
    return () => clearTimeout(timer);
  }, [cooldownRemaining]);

  const selectCatalogItem = useCallback((item: CatalogItem) => {
    const cleanBase = stripEnchantmentFromItemId(item.item_id);
    const parsedEnch = parseEnchantmentFromItemId(item.item_id);
    const supportsQ =
      item.supports_quality !== false && itemSupportsQuality(cleanBase);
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
      setEnchantment((prev) => Math.min(prev, maxEnch));
    }
    setSelectionNonce((n) => n + 1);
    setSearchQuery("");
    setDropdownOpen(false);
  }, []);

  async function handleTierFilterChange(nextTier: number | null) {
    setTierFilter(nextTier);
    if (nextTier === null || !focusedItem) return;
    const candidateId = replaceItemTier(focusedItem.baseId, nextTier);
    if (!candidateId || candidateId === focusedItem.baseId) return;
    try {
      const hit = await api.lookupCatalogItem(candidateId);
      if (hit) {
        const cleanBase = stripEnchantmentFromItemId(hit.item_id);
        const supportsQ =
          hit.supports_quality !== false && itemSupportsQuality(cleanBase);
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
          setEnchantment((prev) => Math.min(prev, maxEnch));
        }
        setSelectionNonce((n) => n + 1);
      } else {
        onNotifyRef.current(
          isEs
            ? `Este objeto no existe en Tier ${nextTier}.`
            : `This item does not exist at Tier ${nextTier}.`,
        );
      }
    } catch {
      /* ignore outside Tauri */
    }
  }

  async function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIdx((prev) =>
        catalogMatches.length > 0 ? (prev + 1) % catalogMatches.length : 0,
      );
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIdx((prev) =>
        catalogMatches.length > 0
          ? (prev - 1 + catalogMatches.length) % catalogMatches.length
          : 0,
      );
      return;
    }
    if (e.key === "Escape") {
      setDropdownOpen(false);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const trimmed = searchQuery.trim();
      if (!trimmed) {
        if (effectiveItemId) {
          void queryFocusedItem(
            effectiveItemId,
            server,
            effectiveQuality,
            false,
          );
        }
        return;
      }

      const matchesFresh =
        lastCatalogQueryRef.current.query === searchQuery &&
        lastCatalogQueryRef.current.tier === tierFilter;
      if (matchesFresh && catalogMatches.length > 0) {
        const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
        if (chosen) {
          selectCatalogItem(chosen);
          return;
        }
      }

      try {
        const immediate = sortCatalogMatchesByTier(
          await api.searchMarketCatalog(trimmed, tierFilter, 12),
          trimmed,
          language,
        );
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
    () => pinnedItems.some((p) => p.itemId === effectiveItemId),
    [pinnedItems, effectiveItemId],
  );

  function togglePinCurrent() {
    if (!focusedItem || !effectiveItemId) return;
    if (isCurrentPinned) {
      setPinnedItems((prev) =>
        prev.filter((p) => p.itemId !== effectiveItemId),
      );
      return;
    }
    if (pinnedItems.length >= MAX_PINNED_ITEMS) {
      onNotify(
        isEs
          ? `Máximo ${MAX_PINNED_ITEMS} objetos fijados.`
          : `Maximum ${MAX_PINNED_ITEMS} pinned items.`,
      );
      return;
    }
    const enchSuffix =
      effectiveEnchantment > 0 ? ` .${effectiveEnchantment}` : "";
    setPinnedItems((prev) => [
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
    setFocusedItem({
      baseId: pinned.baseId,
      nameEn: pinned.nameEn.replace(/\s+\.[1-4]$/, ""),
      nameEs: pinned.nameEs.replace(/\s+\.[1-4]$/, ""),
      supportsQuality: pinned.supportsQuality,
      supportsEnchantment: pinned.supportsEnchantment,
      maxEnchantment: pinned.maxEnchantment,
    });
    setEnchantment(
      pinned.supportsEnchantment
        ? Math.min(pinned.enchantment, pinned.maxEnchantment)
        : 0,
    );
    setSelectionNonce((n) => n + 1);
  }

  function removePinnedItem(itemId: string) {
    setPinnedItems((prev) => prev.filter((p) => p.itemId !== itemId));
  }

  function handleBackToExplorer() {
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

  function handleSendToCrafting() {
    if (!focusedItem) return;
    setCraftingInitialItem({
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
      const fromResponse = isEs
        ? activeItem.display_name_es
        : activeItem.display_name_en;
      if (fromResponse && !isRawAlbionItemId(fromResponse)) {
        return fromResponse;
      }
    }
    if (focusedItem) {
      const baseName = isEs ? focusedItem.nameEs : focusedItem.nameEn;
      if (
        effectiveEnchantment > 0 &&
        !baseName.endsWith(`.${effectiveEnchantment}`)
      ) {
        return `${baseName} .${effectiveEnchantment}`;
      }
      return baseName;
    }
    return activeItem
      ? isEs
        ? activeItem.display_name_es
        : activeItem.display_name_en
      : "";
  }, [
    isShowingCurrentItem,
    activeItem,
    focusedItem,
    effectiveEnchantment,
    isEs,
  ]);

  const activeTier = useMemo(
    () => parseItemTier(effectiveItemId || activeItem?.item_id || ""),
    [effectiveItemId, activeItem],
  );

  const nonEmptyWarning = useMemo(() => {
    if (!response?.warning || isPriceRateLimited || allCitiesZero) return null;
    if (response.warning.toLowerCase().includes("sin cotizaciones recientes")) {
      return null;
    }
    return sanitizeUserMessage(response.warning, language);
  }, [response?.warning, isPriceRateLimited, allCitiesZero, language]);

  const marginPct =
    activeItem &&
    activeItem.cheapest_sell_price > 0 &&
    activeItem.arbitrage_profit_silver > 0
      ? (
          (activeItem.arbitrage_profit_silver /
            activeItem.cheapest_sell_price) *
          100
        ).toFixed(1)
      : null;

  const autocompletePortal =
    showAutocomplete && dropdownRect
      ? createPortal(
          <div
            ref={dropdownPortalRef}
            onMouseDown={(e) => e.preventDefault()}
            style={{
              position: "fixed",
              top: dropdownRect.top,
              left: dropdownRect.left,
              width: dropdownRect.width,
            }}
            className="wl-modal-surface z-[90] max-h-80 overflow-y-auto rounded-xl p-1.5"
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
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleTierFilterChange(null)}
                    className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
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
                const itemQualOk =
                  item.supports_quality !== false &&
                  itemSupportsQuality(item.item_id);
                const previewEnch =
                  parseEnchantmentFromItemId(item.item_id) ||
                  (itemMaxEnch > 0
                    ? Math.min(effectiveEnchantment, itemMaxEnch)
                    : 0);
                const previewId = buildEnchantedItemId(
                  item.item_id,
                  previewEnch,
                  itemMaxEnch,
                );
                const primary = isEs ? item.name_es : item.name_en;
                const secondary = isEs ? item.name_en : item.name_es;
                const showSecondary =
                  secondary &&
                  secondary !== primary &&
                  !isRawAlbionItemId(secondary);
                const active = idx === highlightIdx;
                return (
                  <button
                    key={item.item_id}
                    type="button"
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => selectCatalogItem(item)}
                    className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "bg-[#161619] text-zinc-50"
                        : "text-zinc-200 hover:bg-white/[0.05]"
                    }`}
                  >
                    <AlbionItemIcon
                      itemId={previewId}
                      quality={
                        itemQualOk && effectiveQuality > 0
                          ? effectiveQuality
                          : 1
                      }
                      size={40}
                      alt={primary}
                      className="!h-10 !w-10"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium">
                        {primary}
                      </div>
                      {showSecondary && (
                        <div className="mt-0.5 truncate text-[11.5px] text-zinc-400">
                          {secondary}
                        </div>
                      )}
                    </div>
                    {item.tier > 0 && (
                      <span className="tabular-nums shrink-0 rounded border border-white/[0.1] bg-[#09090B] px-1.5 py-0.5 text-[11px] font-semibold text-zinc-200">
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
    <div className="space-y-4 pb-8">
      <SubTabBar<MarketSubTab>
        activeTab={subTab}
        onChange={setSubTab}
        tabs={[
          {
            id: "prices",
            label: isEs ? "Precios y Flip" : "Prices & Flip",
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
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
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
          <Panel className="space-y-2.5 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div ref={searchBoxRef} className="relative min-w-[220px] flex-1">
                <div ref={searchInputWrapRef} className="relative">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-400" />
                  <input
                    value={searchQuery}
                    onFocus={() => {
                      setDropdownOpen(true);
                      updateDropdownPosition();
                    }}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setDropdownOpen(true);
                    }}
                    onKeyDown={(e) => void handleSearchKeyDown(e)}
                    placeholder={t.searchItemPlaceholder}
                    aria-label={t.searchItemPlaceholder}
                    className="wl-input w-full rounded-lg py-2 pr-8 pl-9 text-[13.5px]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("");
                        setDropdownOpen(false);
                      }}
                      aria-label={isEs ? "Limpiar búsqueda" : "Clear search"}
                      className="absolute top-2.5 right-2.5 text-zinc-400 hover:text-zinc-50"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {autocompletePortal}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Tier */}
                <select
                  value={tierFilter ?? "all"}
                  aria-label={t.tierLabel}
                  onChange={(e) =>
                    void handleTierFilterChange(
                      e.target.value === "all" ? null : Number(e.target.value),
                    )
                  }
                  className="wl-input rounded-lg px-2.5 py-2 text-[13px] font-medium"
                >
                  <option value="all">
                    {t.tierLabel}: {t.tierAll}
                  </option>
                  {TIERS.map((tier) => (
                    <option key={tier} value={tier}>
                      Tier {tier}
                    </option>
                  ))}
                </select>

                {/* Enchantment */}
                <div className="relative">
                  <select
                    value={effectiveEnchantment}
                    disabled={!supportsEnchantment}
                    aria-label={t.enchantLabel}
                    onChange={(e) => setEnchantment(Number(e.target.value))}
                    className="wl-input tabular-nums rounded-lg px-2.5 py-2 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
                    title={
                      !supportsEnchantment ? t.enchantLockedNote : undefined
                    }
                  >
                    {supportsEnchantment ? (
                      Array.from(
                        { length: maxEnchantmentAllowed + 1 },
                        (_, lvl) => lvl,
                      ).map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {t.enchantLabel} .{lvl}
                        </option>
                      ))
                    ) : (
                      <option value={0}>.0</option>
                    )}
                  </select>
                </div>

                {/* Quality */}
                <select
                  value={effectiveQuality}
                  disabled={!supportsQuality}
                  aria-label={t.qualityLabel}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  className="wl-input rounded-lg px-2.5 py-2 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  title={!supportsQuality ? t.qualityFixedNote : undefined}
                >
                  {supportsQuality ? (
                    QUALITIES.map((q) => (
                      <option key={q} value={q}>
                        {q === 0
                          ? `${t.qualityLabel}: ${t.qualityAll}`
                          : qualityLabel(q, language)}
                      </option>
                    ))
                  ) : (
                    <option value={1}>{qualityLabel(1, language)}</option>
                  )}
                </select>
              </div>
            </div>

            {/* Pinned Items Strip (shown inline when viewing an item) */}
            {focusedItem && pinnedItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.07] pt-2.5">
                <span className="tabular-nums mr-1 text-[11.5px] font-medium text-zinc-400">
                  {t.pinnedStripLabel}
                </span>
                {pinnedItems.map((item) => {
                  const isFocused = item.itemId === effectiveItemId;
                  const label = isEs ? item.nameEs : item.nameEn;
                  return (
                    <div
                      key={item.itemId}
                      className={`inline-flex items-center gap-1.5 rounded-lg border py-0.5 pr-1.5 pl-1 text-[12px] font-medium transition-colors ${
                        isFocused
                          ? "border-white/25 bg-white/[0.1] text-white"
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
                        <span className="max-w-40 truncate">{label}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Unpin ${label}`}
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
          </Panel>

          {/* Structured Albion Category Navigator (when no item is selected) */}
          {!focusedItem ? (
            <div className="space-y-4 pt-1">
              {/* Primary Branch Pills + Active Region */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div
                  role="tablist"
                  aria-label={
                    isEs ? "Categorías del catálogo" : "Catalog branches"
                  }
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {pinnedItems.length > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeBranch === "pinned"}
                      onClick={() => setActiveBranch("pinned")}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${
                        activeBranch === "pinned"
                          ? "border-white/25 bg-zinc-100 text-zinc-950"
                          : "border-white/[0.08] bg-[#111113] text-zinc-300 hover:border-white/[0.16] hover:bg-[#161619] hover:text-white"
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                      <span>{isEs ? "Fijados" : "Pinned"}</span>
                      <span
                        className={`tabular-nums text-[11px] ${
                          activeBranch === "pinned"
                            ? "text-zinc-700"
                            : "text-zinc-400"
                        }`}
                      >
                        {pinnedItems.length}
                      </span>
                    </button>
                  )}

                  {PRIMARY_BRANCHES.map((branch) => {
                    const active = activeBranch === branch.id;
                    return (
                      <button
                        key={branch.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveBranch(branch.id)}
                        className={`rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${
                          active
                            ? "border-white/25 bg-zinc-100 text-zinc-950"
                            : "border-white/[0.08] bg-[#111113] text-zinc-300 hover:border-white/[0.16] hover:bg-[#161619] hover:text-white"
                        }`}
                      >
                        {isEs ? branch.labelEs : branch.labelEn}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Contextual Sub-filters per Branch */}
              {activeBranch === "weapons" && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111113] p-2.5">
                  {WEAPON_FAMILIES.map((fam) => {
                    const active = weaponFamily === fam.id;
                    return (
                      <button
                        key={fam.id}
                        type="button"
                        onClick={() => setWeaponFamily(fam.id)}
                        className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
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
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-[#111113] px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11.5px] font-medium text-zinc-400">
                      {isEs ? "Material:" : "Material:"}
                    </span>
                    {ARMOR_MATERIALS.map((mat) => {
                      const active = armorMaterial === mat.id;
                      return (
                        <button
                          key={mat.id}
                          type="button"
                          onClick={() => setArmorMaterial(mat.id)}
                          className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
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

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11.5px] font-medium text-zinc-400">
                      {isEs ? "Pieza:" : "Slot:"}
                    </span>
                    {ARMOR_SLOTS.map((slot) => {
                      const active = armorSlot === slot.id;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          onClick={() => setArmorSlot(slot.id)}
                          className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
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
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111113] p-2.5">
                  {ACCESSORY_KINDS.map((acc) => {
                    const active = accessoryKind === acc.id;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => setAccessoryKind(acc.id)}
                        className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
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
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111113] p-2.5">
                  {RESOURCE_KINDS.map((resOpt) => {
                    const active = resourceKind === resOpt.id;
                    return (
                      <button
                        key={resOpt.id}
                        type="button"
                        onClick={() => setResourceKind(resOpt.id)}
                        className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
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
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111113] p-2.5">
                  {CONSUMABLE_TOOL_KINDS.map((kind) => {
                    const active = consumableKind === kind.id;
                    return (
                      <button
                        key={kind.id}
                        type="button"
                        onClick={() => setConsumableKind(kind.id)}
                        className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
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
                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {pinnedItems.map((pinned) => {
                    const label = isEs ? pinned.nameEs : pinned.nameEn;
                    const tier = parseItemTier(pinned.itemId);
                    const priceQuote =
                      slicePrices[`${server}:${pinned.itemId}`];
                    const cardPrice =
                      priceQuote && priceQuote.best_sell_price > 0
                        ? priceQuote.best_sell_price
                        : priceQuote && priceQuote.best_buy_price > 0
                          ? priceQuote.best_buy_price
                          : 0;
                    const cardCity =
                      priceQuote && priceQuote.best_sell_price > 0
                        ? priceQuote.best_sell_city
                        : (priceQuote?.best_buy_city ?? null);
                    return (
                      <div
                        key={pinned.itemId}
                        className="group relative flex flex-col items-center rounded-lg border border-white/[0.1] bg-[#111113] p-3.5 text-center wl-slide hover:-translate-y-0.5 hover:border-white/[0.24] hover:bg-[#161619]"
                      >
                        <button
                          type="button"
                          onClick={() => removePinnedItem(pinned.itemId)}
                          aria-label={`Unpin ${label}`}
                          className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-400 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.08] hover:text-zinc-100"
                        >
                          <X className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => focusPinnedItem(pinned)}
                          className="flex w-full flex-col items-center gap-2"
                        >
                          <div className="relative">
                            <AlbionItemIcon
                              itemId={pinned.itemId}
                              size={72}
                              alt={label}
                              className="!h-16 !w-16 xl:!h-[72px] xl:!w-[72px]"
                            />
                            {tier > 0 && (
                              <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-[#09090B] px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-200">
                                T{tier}
                                {pinned.enchantment > 0
                                  ? `.${pinned.enchantment}`
                                  : ""}
                              </span>
                            )}
                          </div>
                          <span className="line-clamp-1 w-full text-[13.5px] font-medium text-zinc-200 group-hover:text-white">
                            {label}
                          </span>
                          <span
                            title={
                              cardPrice > 0
                                ? `${formatSilver(cardPrice, language)} ${isEs ? "plata" : "silver"}${cardCity ? ` · ${cardCity}` : ""}`
                                : undefined
                            }
                            className={`tabular-nums text-[14px] font-semibold leading-none ${
                              cardPrice > 0 ? "text-[#D4B475]" : "text-zinc-400"
                            }`}
                          >
                            {cardPrice > 0
                              ? formatCompactSilver(cardPrice, language)
                              : slicePricesLoading && !priceQuote
                                ? "…"
                                : "—"}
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
                    <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                      {Array.from({ length: 12 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="h-[144px] animate-pulse rounded-lg border border-white/[0.06] bg-[#111113]"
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
                      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                        {browseItems.map((item) => {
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
                          return (
                            <CatalogTile
                              key={item.item_id}
                              item={item}
                              language={language}
                              previewId={previewId}
                              appliedEnch={appliedEnch}
                              priceQuote={slicePrices[`${server}:${previewId}`]}
                              slicePricesLoading={
                                slicePricesLoading &&
                                !slicePrices[`${server}:${previewId}`]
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
            <div className="space-y-4">
              {/* Unified Hero Item Card */}
              <Panel className="overflow-hidden">
                <div className="relative flex flex-wrap items-center justify-between gap-4 p-5">
                  <div className="flex min-w-0 items-center gap-4">
                    <div className="relative flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                      <AlbionItemIcon
                        itemId={effectiveItemId || activeItem?.item_id || ""}
                        quality={effectiveQuality > 0 ? effectiveQuality : 1}
                        size={64}
                        alt={activeDisplayName}
                        className="!rounded-md !border-0 !bg-transparent"
                      />
                    </div>

                    <div className="min-w-0 space-y-2">
                      <h3 className="font-display truncate text-xl font-bold leading-tight tracking-tight text-zinc-50 sm:text-2xl">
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

                        {!supportsEnchantment && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-400">
                            <Lock className="h-2.5 w-2.5" />
                            <span>.0</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isPriceRateLimited && (
                      <span className="tabular-nums inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2.5 py-1.5 text-[12px] font-medium text-zinc-300">
                        <Clock className="h-3.5 w-3.5 text-zinc-400" />
                        <span>
                          {t.rateLimitedPill}
                          {cooldownRemaining > 0
                            ? ` (${cooldownRemaining}s)`
                            : ""}
                        </span>
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={handleSendToCrafting}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                    >
                      <Hammer className="h-3.5 w-3.5 text-zinc-400" />
                      <span>{isEs ? "Crafteo" : "Craft"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={togglePinCurrent}
                      className={`wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] ${
                        isCurrentPinned
                          ? "!border-white/25 !bg-white/[0.12] !text-white"
                          : ""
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
                      className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                      />
                      <span>{t.forceRefresh}</span>
                    </button>
                  </div>
                </div>

                {/* Anchored Key Price Highlights Strip */}
                <div
                  className={`grid grid-cols-2 divide-y divide-white/[0.07] border-t border-white/[0.08] bg-white/[0.015] transition-opacity duration-150 sm:divide-y-0 lg:grid-cols-4 lg:divide-x ${
                    loading ? "opacity-60" : "opacity-100"
                  }`}
                >
                  {/* Mejor venta */}
                  <div className="px-5 py-4">
                    <div className="text-[12px] font-medium text-zinc-400">
                      {t.cheapestSell}
                    </div>
                    <div className="font-display tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight text-zinc-100">
                      {activeItem && activeItem.cheapest_sell_price > 0
                        ? formatSilver(activeItem.cheapest_sell_price, language)
                        : "—"}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-400">
                      <span className="truncate">
                        {activeItem?.cheapest_sell_city ?? "—"}
                      </span>
                      {activeItem &&
                        showQualityBadges &&
                        (activeItem.cheapest_sell_quality ?? 0) > 0 && (
                          <QualityBadge
                            quality={activeItem.cheapest_sell_quality ?? 0}
                            language={language}
                          />
                        )}
                    </div>
                  </div>

                  {/* Mejor compra */}
                  <div className="px-5 py-4">
                    <div className="text-[12px] font-medium text-zinc-400">
                      {t.bestBuyOrder}
                    </div>
                    <div className="font-display tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight text-zinc-100">
                      {activeItem && activeItem.highest_buy_price > 0
                        ? formatSilver(activeItem.highest_buy_price, language)
                        : "—"}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-400">
                      <span className="truncate">
                        {activeItem?.highest_buy_city ?? "—"}
                      </span>
                      {activeItem &&
                        showQualityBadges &&
                        (activeItem.highest_buy_quality ?? 0) > 0 && (
                          <QualityBadge
                            quality={activeItem.highest_buy_quality ?? 0}
                            language={language}
                          />
                        )}
                    </div>
                  </div>

                  {/* Black Market */}
                  <div className="px-5 py-4">
                    <div className="text-[12px] font-medium text-zinc-400">
                      {t.blackMarket}
                    </div>
                    <div className="font-display tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight text-[#D4B475]">
                      {activeItem && activeItem.black_market_buy_price > 0
                        ? formatSilver(
                            activeItem.black_market_buy_price,
                            language,
                          )
                        : "—"}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-400">
                      <span>{isEs ? "Compra máx." : "Buy max"}</span>
                      {activeItem &&
                        activeItem.black_market_buy_price > 0 &&
                        showQualityBadges &&
                        (activeItem.black_market_buy_quality ?? 0) > 0 && (
                          <QualityBadge
                            quality={activeItem.black_market_buy_quality ?? 0}
                            language={language}
                          />
                        )}
                    </div>
                  </div>

                  {/* Margen */}
                  <div className="px-5 py-4">
                    <div className="text-[12px] font-medium text-zinc-400">
                      {isEs ? "Margen" : "Margin"}
                    </div>
                    <div
                      className={`font-display tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight ${
                        activeItem && activeItem.arbitrage_profit_silver > 0
                          ? "text-[#52B788]"
                          : "text-zinc-400"
                      }`}
                    >
                      {activeItem && activeItem.arbitrage_profit_silver > 0
                        ? `+${formatSilver(activeItem.arbitrage_profit_silver, language)}`
                        : "—"}
                    </div>
                    <div className="tabular-nums mt-1.5 text-[12px] text-zinc-400">
                      {marginPct ? (
                        <span className="font-semibold text-[#52B788]">
                          +{marginPct}%
                        </span>
                      ) : (
                        "—"
                      )}
                    </div>
                  </div>
                </div>
              </Panel>

              {/* Quotes Table + Auto-Loaded Interactive Price History Chart */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                {/* City Quotes */}
                <Panel className="overflow-hidden xl:col-span-7">
                  <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
                        {isEs ? "Cotizaciones por ciudad" : "Quotes by city"}
                      </h3>
                      {loading && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[11.5px] font-medium text-zinc-200">
                          <RefreshCw className="h-3 w-3 animate-spin text-zinc-400" />
                          <span>
                            {isEs ? "Actualizando..." : "Updating..."}
                          </span>
                        </span>
                      )}
                    </div>
                    <span className="text-[12px] font-medium text-zinc-400">
                      {isEs ? "Plata" : "Silver"}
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
                      <div className="flex items-center justify-center py-10 text-[13px] text-zinc-300">
                        <RefreshCw className="mr-2 h-4 w-4 animate-spin text-zinc-400" />
                        {isEs ? "Consultando precios..." : "Fetching prices..."}
                      </div>
                    ) : allCitiesZero && !loading ? (
                      <div className="flex min-h-[260px] flex-col items-center justify-center gap-4 px-4 py-10 text-center">
                        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.08] bg-[#0D0D10] text-zinc-400">
                          <TrendingUp className="h-5 w-5" />
                        </div>
                        <div className="max-w-md space-y-1.5">
                          <div className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                            {isEs
                              ? "Sin precios recientes para este objeto"
                              : "No recent prices for this item"}
                          </div>
                          <p className="text-[12.5px] leading-relaxed text-zinc-400">
                            {isEs
                              ? `No hay cotizaciones registradas en ninguna ciudad de ${serverLabel(server, language)}. Prueba otro tier o encantamiento, o actualiza para volver a consultar.`
                              : `No quotes recorded across any city on ${serverLabel(server, language)}. Try another tier or enchantment, or refresh to check again.`}
                          </p>
                        </div>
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
                          className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[12.5px]"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 text-zinc-300 ${loading ? "animate-spin" : ""}`}
                          />
                          <span>{isEs ? "Actualizar" : "Refresh"}</span>
                        </button>
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-[13px]">
                          <thead>
                            <tr className="border-b border-white/[0.09] text-[12px] font-medium text-zinc-400">
                              <th className="py-2 pr-3">
                                {isEs ? "Ciudad" : "City"}
                              </th>
                              <th className="py-2 pr-3 text-right">
                                {isEs ? "Venta mín." : "Sell min"}
                              </th>
                              <th className="py-2 pr-3 text-right">
                                {isEs ? "Compra máx." : "Buy max"}
                              </th>
                              <th className="py-2 text-right">
                                {isEs ? "Actualizado" : "Updated"}
                              </th>
                            </tr>
                          </thead>
                          <tbody
                            className={`divide-y divide-white/[0.06] transition-opacity duration-150 ${
                              loading ? "opacity-55" : "opacity-100"
                            }`}
                          >
                            {activeItem.quotes.map((q) => {
                              const hasPrice =
                                q.sell_price_min > 0 || q.buy_price_max > 0;
                              const isBestSell =
                                q.sell_price_min > 0 &&
                                q.city === activeItem.cheapest_sell_city;
                              const isBM = q.city === "Black Market";
                              const sellQ = q.sell_quality || q.quality;
                              const buyQ = q.buy_quality || q.quality;
                              const rawBestDate = resolveBestQuoteDate(
                                q.sell_price_min_date,
                                q.buy_price_max_date,
                              );
                              const humanDate = formatHumanTimestamp(
                                rawBestDate,
                                language,
                              );

                              return (
                                <tr
                                  key={q.city}
                                  className={`transition-colors ${
                                    !hasPrice
                                      ? "opacity-40 hover:opacity-70"
                                      : isBestSell
                                        ? "bg-white/[0.045] hover:bg-white/[0.07]"
                                        : "hover:bg-white/[0.03]"
                                  }`}
                                >
                                  <td className="py-2.5 pr-3">
                                    <div className="flex items-center gap-2">
                                      <span
                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                          isBestSell
                                            ? "bg-zinc-100"
                                            : isBM && q.buy_price_max > 0
                                              ? "bg-[#D4B475]"
                                              : hasPrice
                                                ? "bg-zinc-600"
                                                : "bg-zinc-800"
                                        }`}
                                      />
                                      <span
                                        className={`font-medium ${
                                          hasPrice
                                            ? "text-zinc-50"
                                            : "text-zinc-400"
                                        }`}
                                      >
                                        {q.city}
                                      </span>
                                    </div>
                                  </td>
                                  <td
                                    className={`tabular-nums py-2.5 pr-3 text-right ${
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
                                  </td>
                                  <td
                                    className={`tabular-nums py-2.5 pr-3 text-right ${
                                      isBM && q.buy_price_max > 0
                                        ? "font-bold text-[#D4B475]"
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
                                  </td>
                                  <td
                                    title={humanDate.exactUtc}
                                    className={`tabular-nums py-2.5 text-right text-[12px] ${
                                      hasPrice
                                        ? "text-zinc-300"
                                        : "text-zinc-400"
                                    }`}
                                  >
                                    {humanDate.label}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </Panel>

                {/* Auto-Loaded Interactive Price History Chart */}
                <Panel className="overflow-hidden xl:col-span-5">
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
                </Panel>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
