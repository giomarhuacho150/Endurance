import { useDismissLayer } from "../lib/shortcuts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Castle,
  Tent,
  TreePalm,
  ChevronDown,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { SilverInput } from "./SilverInput";
import {
  buildEnchantedItemId,
  isRawAlbionItemId,
  itemSupportsEnchantment,
  maxEnchantmentForItem,
  parseEnchantmentFromItemId,
  parseItemTier,
  replaceItemTier,
  stripEnchantmentFromItemId,
} from "../lib/albionItems";
import { formatCompactSilver, formatSilver } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  CatalogItem,
  CraftingProfitReport,
  CraftingRecipe,
  ItemMarketComparison,
  Language,
} from "../types/pandora";

export interface CraftingInitialItem {
  baseId: string;
  enchantment?: number;
  nameEn?: string;
  nameEs?: string;
}

interface CraftingCalculatorProps {
  language: Language;
  server: AlbionServer;
  initialItem?: CraftingInitialItem | null;
  onNotify: (msg: string) => void;
}

interface DropdownRect {
  top: number;
  left: number;
  width: number;
}

const TIERS = [4, 5, 6, 7, 8] as const;
const ENCHANTS = [0, 1, 2, 3, 4] as const;
const QUICK_QUANTITIES = [1, 10, 50] as const;

const CRAFTING_CITIES = [
  "Lymhurst",
  "Martlock",
  "Bridgewatch",
  "Fort Sterling",
  "Thetford",
  "Caerleon",
  "Brecilien",
] as const;

const HIDEOUT_LOCATION_ID = "Hideout";

const HO_BIOMES = [
  {
    city: "Thetford",
    labelEs: "Pantano",
    labelEn: "Swamp",
  },
  {
    city: "Lymhurst",
    labelEs: "Bosque",
    labelEn: "Forest",
  },
  {
    city: "Bridgewatch",
    labelEs: "Estepa",
    labelEn: "Steppe",
  },
  {
    city: "Martlock",
    labelEs: "Tierras Altas",
    labelEn: "Highlands",
  },
  {
    city: "Fort Sterling",
    labelEs: "Montaña",
    labelEn: "Mountain",
  },
] as const;

const HO_POWER_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const HO_ZONE_QUALITIES = [1, 2, 3, 4, 5, 6] as const;

const SELL_CITIES = [
  "Black Market",
  "Caerleon",
  "Lymhurst",
  "Martlock",
  "Bridgewatch",
  "Fort Sterling",
  "Thetford",
  "Brecilien",
] as const;

const CRAFTING_RECENTS_STORAGE_KEY = "pandora.crafting.recents.v1";
const CRAFTING_PREFS_STORAGE_KEY = "pandora.crafting.prefs.v1";
const MAX_RECENT_CRAFT_ITEMS = 8;

interface CraftingPrefs {
  craftingCity: string;
  island: boolean;
  hoPowerLevel: number;
  hoZoneQuality: number;
  hoBiome: string;
  stationFeePer100: number;
  sellCity: string;
  premiumTax: boolean;
  includeSetupFee: boolean;
  craftsQty: number;
}

const DEFAULT_CRAFTING_PREFS: CraftingPrefs = {
  craftingCity: "Lymhurst",
  island: false,
  hoPowerLevel: 5,
  hoZoneQuality: 3,
  hoBiome: "Lymhurst",
  stationFeePer100: 400,
  sellCity: "Black Market",
  premiumTax: true,
  includeSetupFee: true,
  craftsQty: 10,
};

function loadCraftingPrefs(): CraftingPrefs {
  try {
    const raw = window.localStorage.getItem(CRAFTING_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_CRAFTING_PREFS;
    const parsed = JSON.parse(raw) as Partial<CraftingPrefs>;
    const validLocations: readonly string[] = [
      ...CRAFTING_CITIES,
      HIDEOUT_LOCATION_ID,
    ];
    const validBiomes: readonly string[] = HO_BIOMES.map((b) => b.city);
    const validSell: readonly string[] = SELL_CITIES;
    return {
      island:
        parsed.island === true && parsed.craftingCity !== HIDEOUT_LOCATION_ID,
      craftingCity:
        typeof parsed.craftingCity === "string" &&
        validLocations.includes(parsed.craftingCity)
          ? parsed.craftingCity
          : DEFAULT_CRAFTING_PREFS.craftingCity,
      hoPowerLevel:
        typeof parsed.hoPowerLevel === "number" &&
        Number.isFinite(parsed.hoPowerLevel)
          ? Math.min(9, Math.max(1, Math.trunc(parsed.hoPowerLevel)))
          : DEFAULT_CRAFTING_PREFS.hoPowerLevel,
      hoZoneQuality:
        typeof parsed.hoZoneQuality === "number" &&
        Number.isFinite(parsed.hoZoneQuality)
          ? Math.min(6, Math.max(1, Math.trunc(parsed.hoZoneQuality)))
          : DEFAULT_CRAFTING_PREFS.hoZoneQuality,
      hoBiome:
        typeof parsed.hoBiome === "string" &&
        validBiomes.includes(parsed.hoBiome)
          ? parsed.hoBiome
          : DEFAULT_CRAFTING_PREFS.hoBiome,
      stationFeePer100:
        typeof parsed.stationFeePer100 === "number" &&
        Number.isFinite(parsed.stationFeePer100)
          ? Math.min(9999, Math.max(0, Math.round(parsed.stationFeePer100)))
          : DEFAULT_CRAFTING_PREFS.stationFeePer100,
      sellCity:
        typeof parsed.sellCity === "string" &&
        validSell.includes(parsed.sellCity)
          ? parsed.sellCity
          : DEFAULT_CRAFTING_PREFS.sellCity,
      premiumTax:
        typeof parsed.premiumTax === "boolean"
          ? parsed.premiumTax
          : DEFAULT_CRAFTING_PREFS.premiumTax,
      includeSetupFee:
        typeof parsed.includeSetupFee === "boolean"
          ? parsed.includeSetupFee
          : DEFAULT_CRAFTING_PREFS.includeSetupFee,
      craftsQty:
        typeof parsed.craftsQty === "number" &&
        Number.isFinite(parsed.craftsQty)
          ? Math.min(9999, Math.max(1, Math.trunc(parsed.craftsQty)))
          : DEFAULT_CRAFTING_PREFS.craftsQty,
    };
  } catch {
    return DEFAULT_CRAFTING_PREFS;
  }
}

function saveCraftingPrefs(prefs: CraftingPrefs): void {
  try {
    window.localStorage.setItem(
      CRAFTING_PREFS_STORAGE_KEY,
      JSON.stringify(prefs),
    );
  } catch {
    /* ignore storage quota/private-mode errors */
  }
}

interface RecentCraftItem {
  baseId: string;
  enchantment: number;
  nameEs: string;
  nameEn: string;
}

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

function loadRecentCrafts(): RecentCraftItem[] {
  try {
    const raw = window.localStorage.getItem(CRAFTING_RECENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is RecentCraftItem =>
          Boolean(entry) &&
          typeof entry.baseId === "string" &&
          entry.baseId.trim().length > 0 &&
          typeof entry.nameEs === "string" &&
          typeof entry.nameEn === "string",
      )
      .slice(0, MAX_RECENT_CRAFT_ITEMS);
  } catch {
    return [];
  }
}

function saveRecentCrafts(items: RecentCraftItem[]): void {
  try {
    window.localStorage.setItem(
      CRAFTING_RECENTS_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_RECENT_CRAFT_ITEMS)),
    );
  } catch {
    /* ignore quota/private-mode errors */
  }
}

function pickBestMaterialBuyPrice(
  comp: ItemMarketComparison | undefined,
  preferredCity: string,
): { price: number; city: string | null } {
  if (!comp) return { price: 0, city: null };
  // Prefer the crafting city's sell_price_min (instant buy at crafting hub),
  // otherwise fall back to the cheapest Royal city sell_price_min, then highest buy order.
  const cityQuote = comp.quotes.find(
    (q) => q.city.toLowerCase() === preferredCity.toLowerCase(),
  );
  if (cityQuote && cityQuote.sell_price_min > 0) {
    return { price: cityQuote.sell_price_min, city: cityQuote.city };
  }
  if (comp.cheapest_sell_price > 0) {
    return { price: comp.cheapest_sell_price, city: comp.cheapest_sell_city };
  }
  if (comp.highest_buy_price > 0) {
    return { price: comp.highest_buy_price, city: comp.highest_buy_city };
  }
  return { price: 0, city: null };
}

function pickSellPriceForCity(
  comp: ItemMarketComparison | undefined,
  sellCity: string,
  sellOrder: boolean,
): {
  price: number;
  city: string | null;
  alternativeCity: string | null;
  alternativePrice: number;
} {
  if (!comp) {
    return { price: 0, city: null, alternativeCity: null, alternativePrice: 0 };
  }
  const target = comp.quotes.find(
    (q) => q.city.toLowerCase() === sellCity.toLowerCase(),
  );
  const price = sellOrder ? target?.sell_price_min : target?.buy_price_max;
  if (price && price > 0) {
    return {
      price,
      city: sellCity,
      alternativeCity: null,
      alternativePrice: 0,
    };
  }
  const alternativeCity = sellOrder
    ? comp.cheapest_sell_city
    : comp.highest_buy_city;
  const alternativePrice = sellOrder
    ? comp.cheapest_sell_price
    : comp.highest_buy_price;
  if (alternativeCity && alternativeCity !== sellCity && alternativePrice > 0) {
    return { price: 0, city: null, alternativeCity, alternativePrice };
  }
  return { price: 0, city: null, alternativeCity: null, alternativePrice: 0 };
}

const field =
  "flex min-w-0 flex-col gap-1 text-xs font-medium text-zinc-400 2xl:gap-1.5";
const control =
  "wl-input no-spinners h-9 w-full min-w-0 rounded-lg px-2.5 tabular-nums";
const segment =
  "flex min-w-0 items-center gap-0.5 rounded-lg bg-inset p-0.5";
const choice =
  "flex-1 rounded-md px-2 py-1 text-[12px] font-semibold text-zinc-400 hover:text-white aria-pressed:bg-white aria-pressed:text-slate-950 disabled:opacity-30";
const panel =
  "min-w-0 overflow-hidden rounded-xl border border-white/[0.08] bg-surface";
const heading = "font-display text-[16px] font-semibold 2xl:text-[19px]";

function integer(value: string, max: number, min = 0) {
  return Math.min(max, Math.max(min, Math.trunc(Number(value) || 0)));
}

export function CraftingCalculator({
  language,
  server,
  initialItem,
  onNotify,
}: CraftingCalculatorProps) {
  const isEs = language === "es";

  // Selected item & search
  const [searchQuery, setSearchQuery] = useState("");
  const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);
  const [highlightIdx, setHighlightIdx] = useState(0);

  const [recentCrafts, setRecentCrafts] = useState(loadRecentCrafts);
  const firstItem = initialItem ??
    recentCrafts[0] ?? { baseId: "T6_2H_CLEAVER_HELL" };
  const [selectedBaseId, setSelectedBaseId] = useState(() =>
    stripEnchantmentFromItemId(firstItem.baseId),
  );
  const [selectedNameEs, setSelectedNameEs] = useState(firstItem.nameEs ?? "");
  const [selectedNameEn, setSelectedNameEn] = useState(firstItem.nameEn ?? "");
  const [enchantment, setEnchantment] = useState(firstItem.enchantment ?? 0);
  const [expanded, setExpanded] = useState(false);
  useDismissLayer(expanded, () => setExpanded(false), false);
  const [qtyDraft, setQtyDraft] = useState<string | null>(null);

  // Crafting parameters (persisted cleanly in localStorage)
  const initialPrefs = useMemo(() => loadCraftingPrefs(), []);
  const [craftsQty, setCraftsQty] = useState<number>(initialPrefs.craftsQty);
  const [craftingCity, setCraftingCity] = useState<string>(
    initialPrefs.craftingCity,
  );
  const [hoPowerLevel, setHoPowerLevel] = useState<number>(
    initialPrefs.hoPowerLevel,
  );
  const [hoZoneQuality, setHoZoneQuality] = useState<number>(
    initialPrefs.hoZoneQuality,
  );
  const [hoBiome, setHoBiome] = useState<string>(initialPrefs.hoBiome);
  const [island, setIsland] = useState(initialPrefs.island);
  const [totalFce, setTotalFce] = useState(0);
  const [journalTier, setJournalTier] = useState(0);
  const [journalFame, setJournalFame] = useState(0);
  const [emptyPrice, setEmptyPrice] = useState(0);
  const [filledPrice, setFilledPrice] = useState(0);
  const [useFocus, setUseFocus] = useState<boolean>(false);
  const [focusOverrideStr, setFocusOverrideStr] = useState<string | null>(null);
  const [rrrOverrideStr, setRrrOverrideStr] = useState<string | null>(null);
  const [stationFeePer100, setStationFeePer100] = useState<number>(
    initialPrefs.stationFeePer100,
  );
  const [sellCity, setSellCity] = useState<string>(initialPrefs.sellCity);
  const [premiumTax, setPremiumTax] = useState<boolean>(
    initialPrefs.premiumTax,
  );
  const [includeSetupFee, setIncludeSetupFee] = useState<boolean>(
    initialPrefs.includeSetupFee,
  );

  useEffect(() => {
    saveCraftingPrefs({
      island,
      craftingCity,
      hoPowerLevel,
      hoZoneQuality,
      hoBiome,
      stationFeePer100,
      sellCity,
      premiumTax,
      includeSetupFee,
      craftsQty,
    });
  }, [
    island,
    craftingCity,
    hoPowerLevel,
    hoZoneQuality,
    hoBiome,
    stationFeePer100,
    sellCity,
    premiumTax,
    includeSetupFee,
    craftsQty,
  ]);

  // Recipe & live prices state
  const [recipe, setRecipe] = useState<CraftingRecipe | null>(null);
  const [recipeLoading, setRecipeLoading] = useState<boolean>(false);
  const [syncingRecipes, setSyncingRecipes] = useState<boolean>(false);
  const [recipesVersion, setRecipesVersion] = useState<number>(0);

  const [quotesByItemId, setQuotesByItemId] = useState<
    Record<string, ItemMarketComparison>
  >({});
  const [materialPriceOverrides, setMaterialPriceOverrides] = useState<
    Record<string, number>
  >({});
  const [sellPriceOverride, setSellPriceOverride] = useState<number | null>(
    null,
  );

  const [fetchingPrices, setFetchingPrices] = useState<boolean>(false);
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(0);
  const [lastUpdatedLabel, setLastUpdatedLabel] = useState<string>("");

  const searchInputWrapRef = useRef<HTMLDivElement>(null);
  const dropdownPortalRef = useRef<HTMLDivElement>(null);
  const priceFetchSeqRef = useRef(0);
  const selectedNamesRef = useRef({ es: selectedNameEs, en: selectedNameEn });
  selectedNamesRef.current = { es: selectedNameEs, en: selectedNameEn };
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const recordRecentCraft = useCallback((entry: RecentCraftItem) => {
    const cleanBase = stripEnchantmentFromItemId(entry.baseId);
    if (!cleanBase) return;
    const cleanEs = entry.nameEs.replace(/\s+\.[1-4]$/, "").trim();
    const cleanEn = entry.nameEn.replace(/\s+\.[1-4]$/, "").trim();
    if (!cleanEs && !cleanEn) return;
    setRecentCrafts((prev) => {
      const filtered = prev.filter((r) => r.baseId !== cleanBase);
      const next = [
        {
          baseId: cleanBase,
          enchantment: Math.max(0, Math.min(4, entry.enchantment || 0)),
          nameEs: cleanEs || cleanEn,
          nameEn: cleanEn || cleanEs,
        },
        ...filtered,
      ].slice(0, MAX_RECENT_CRAFT_ITEMS);
      saveRecentCrafts(next);
      return next;
    });
  }, []);

  const removeRecentCraft = useCallback((baseId: string) => {
    setRecentCrafts((prev) => {
      const next = prev.filter((r) => r.baseId !== baseId);
      saveRecentCrafts(next);
      return next;
    });
  }, []);

  // Apply external pre-selection when user clicks "Crafteo" from Precios y Flip
  useEffect(() => {
    if (!initialItem?.baseId) return;
    const clean = stripEnchantmentFromItemId(initialItem.baseId);
    const nextEnch = itemSupportsEnchantment(clean)
      ? (initialItem.enchantment ?? 0)
      : 0;
    setSelectedBaseId(clean);
    if (initialItem.nameEs) setSelectedNameEs(initialItem.nameEs);
    if (initialItem.nameEn) setSelectedNameEn(initialItem.nameEn);
    setEnchantment(nextEnch);
    setSellPriceOverride(null);
    setMaterialPriceOverrides({});
  }, [initialItem]);

  // Silently ensure official ao-bin-dumps recipes are cached on disk
  useEffect(() => {
    let active = true;
    api
      .ensureCraftingRecipes(false)
      .then((st) => {
        if (active && st.total_recipes > 0) {
          setRecipesVersion((v) => v + 1);
        }
      })
      .catch(() => {
        /* ignore outside Tauri */
      });
    return () => {
      active = false;
    };
  }, []);

  // Search catalog autocomplete
  useEffect(() => {
    if (!searchQuery.trim()) {
      setCatalogMatches([]);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api
        .searchMarketCatalog(searchQuery, null, 12)
        .then((matches) => {
          if (!active) return;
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
  }, [searchQuery, language]);

  const showAutocomplete =
    dropdownOpen && (!!searchQuery.trim() || recentCrafts.length > 0);

  const updateDropdownPosition = useCallback(() => {
    const anchor = searchInputWrapRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    setDropdownRect({
      top: rect.bottom + 6,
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
      if (
        !searchInputWrapRef.current?.contains(target) &&
        !dropdownPortalRef.current?.contains(target)
      ) {
        setDropdownOpen(false);
        setSearchQuery("");
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const maxEnchant = useMemo(
    () => (selectedBaseId ? maxEnchantmentForItem(selectedBaseId) : 0),
    [selectedBaseId],
  );
  const supportsEnchant = maxEnchant > 0;
  const effectiveEnchantment = supportsEnchant
    ? Math.min(enchantment, maxEnchant)
    : 0;
  const activeTier = useMemo(
    () => (selectedBaseId ? parseItemTier(selectedBaseId) : 0),
    [selectedBaseId],
  );
  const targetItemId = useMemo(
    () =>
      selectedBaseId
        ? buildEnchantedItemId(selectedBaseId, effectiveEnchantment, maxEnchant)
        : "",
    [selectedBaseId, effectiveEnchantment, maxEnchant],
  );

  useEffect(() => {
    setFocusOverrideStr(null);
    setRrrOverrideStr(null);
    setJournalTier(0);
    setJournalFame(0);
    setEmptyPrice(0);
    setFilledPrice(0);
    setTotalFce(0);
  }, [targetItemId]);

  // Fetch recipe from Rust whenever target item or enchantment changes
  useEffect(() => {
    if (!selectedBaseId) {
      setRecipe(null);
      setRecipeLoading(false);
      setQuotesByItemId({});
      setLastUpdatedLabel("");
      return;
    }
    let active = true;
    setRecipeLoading(true);
    setRecipe(null);
    api
      .getCraftingRecipe(selectedBaseId, effectiveEnchantment)
      .then((found) => {
        if (!active) return;
        setRecipe(found);
        if (found && found.materials.length > 0) {
          const nextEs = !isRawAlbionItemId(found.name_es)
            ? found.name_es.replace(/\s+\.[1-4]$/, "")
            : selectedNamesRef.current.es;
          const nextEn = !isRawAlbionItemId(found.name_en)
            ? found.name_en.replace(/\s+\.[1-4]$/, "")
            : selectedNamesRef.current.en;
          if (nextEs) setSelectedNameEs(nextEs);
          if (nextEn) setSelectedNameEn(nextEn);
          if (nextEs || nextEn) {
            recordRecentCraft({
              baseId: selectedBaseId,
              enchantment: effectiveEnchantment,
              nameEs: nextEs || nextEn,
              nameEn: nextEn || nextEs,
            });
          }
        } else if (!found) {
          removeRecentCraft(selectedBaseId);
        }
      })
      .catch(() => {
        if (active) setRecipe(null);
      })
      .finally(() => {
        if (active) setRecipeLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    selectedBaseId,
    effectiveEnchantment,
    recipesVersion,
    recordRecentCraft,
    removeRecentCraft,
  ]);

  // Single batched AODP fetch for finished item + all materials (cache-first or force live)
  const fetchBatchedPrices = useCallback(
    async (
      activeRecipe: CraftingRecipe,
      targetServer: AlbionServer,
      forceRefresh: boolean,
    ) => {
      const ids = Array.from(
        new Set([
          activeRecipe.item_id,
          ...activeRecipe.materials.map((m) => m.item_id),
        ]),
      );
      if (ids.length === 0) return;

      const seq = ++priceFetchSeqRef.current;
      setFetchingPrices(true);
      try {
        const res = await api.fetchCraftingPrices({
          server: targetServer,
          item_ids: ids,
          locations: [],
          quality: 1,
          force_refresh: forceRefresh,
          cache_only: false,
        });
        if (seq !== priceFetchSeqRef.current) return;

        const map: Record<string, ItemMarketComparison> = {};
        for (const item of res.items) {
          map[item.item_id] = item;
        }
        setQuotesByItemId(map);
        setCooldownRemaining(
          res.rate_limited ? Math.max(0, res.cooldown_secs || 5) : 0,
        );

        const nowTime = new Date().toLocaleTimeString(
          isEs ? "es-ES" : "en-GB",
          {
            hour: "2-digit",
            minute: "2-digit",
          },
        );
        setLastUpdatedLabel(
          res.rate_limited
            ? isEs
              ? "Pausa breve · precios recientes"
              : "Brief pause · recent prices"
            : isEs
              ? `Actualizado · ${nowTime}`
              : `Updated · ${nowTime}`,
        );

        if (forceRefresh && !res.rate_limited) {
          onNotifyRef.current(
            isEs
              ? `Precios actualizados (${ids.length} objetos).`
              : `Prices updated (${ids.length} items).`,
          );
        }
      } catch {
        if (seq === priceFetchSeqRef.current) {
          onNotifyRef.current(
            isEs ? "No se pudieron actualizar los precios." : "Could not refresh prices.",
          );
        }
      } finally {
        if (seq === priceFetchSeqRef.current) {
          setFetchingPrices(false);
        }
      }
    },
    [isEs],
  );

  // Clear the previous item before fetching. Never erase a manual price
  // entered while a quote request is in flight.
  useEffect(() => {
    setMaterialPriceOverrides({});
    setSellPriceOverride(null);
    setQuotesByItemId({});
    setLastUpdatedLabel("");
    setFetchingPrices(false);
  }, [targetItemId, server]);

  // Auto-load batched prices cleanly whenever recipe or server changes
  useEffect(() => {
    if (!recipe) return;
    const timer = setTimeout(() => {
      void fetchBatchedPrices(recipe, server, false);
    }, 120);
    return () => {
      clearTimeout(timer);
      priceFetchSeqRef.current += 1;
    };
  }, [recipe, server, fetchBatchedPrices]);

  // Cooldown timer when AODP returns HTTP 429
  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const timer = setTimeout(() => {
      setCooldownRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldownRemaining]);

  const selectCatalogItem = useCallback((item: CatalogItem) => {
    const cleanBase = stripEnchantmentFromItemId(item.item_id);
    const parsedEnch = parseEnchantmentFromItemId(item.item_id);
    const enchOk =
      item.supports_enchantment !== false && itemSupportsEnchantment(cleanBase);
    const cleanEs = item.name_es.replace(/\s+\.[1-4]$/, "");
    const cleanEn = item.name_en.replace(/\s+\.[1-4]$/, "");
    const nextEnch = enchOk ? parsedEnch : 0;
    setSelectedBaseId(cleanBase);
    setSelectedNameEs(cleanEs);
    setSelectedNameEn(cleanEn);
    setEnchantment(nextEnch);
    setSellPriceOverride(null);
    setMaterialPriceOverrides({});
    setRrrOverrideStr(null);
    setFocusOverrideStr(null);
    setSearchQuery("");
    setDropdownOpen(false);
  }, []);

  function handleTierSwitch(nextTier: number) {
    const candidate = replaceItemTier(selectedBaseId, nextTier);
    if (!candidate || candidate === selectedBaseId) return;
    setSelectedNameEs("");
    setSelectedNameEn("");
    setSelectedBaseId(candidate);
  }

  function handleSelectRecent(item: RecentCraftItem) {
    setDropdownOpen(false);
    setSearchQuery("");
    setSelectedBaseId(item.baseId);
    setSelectedNameEs(item.nameEs);
    setSelectedNameEn(item.nameEn);
    setEnchantment(itemSupportsEnchantment(item.baseId) ? item.enchantment : 0);
    setSellPriceOverride(null);
    setMaterialPriceOverrides({});
    setRrrOverrideStr(null);
    setFocusOverrideStr(null);
  }

  async function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (
      !searchQuery.trim() &&
      e.key === "Enter" &&
      dropdownOpen &&
      recentCrafts[highlightIdx]
    ) {
      e.preventDefault();
      handleSelectRecent(recentCrafts[highlightIdx]);
      return;
    }
    const matchCount = searchQuery.trim()
      ? catalogMatches.length
      : recentCrafts.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIdx((p) => (matchCount > 0 ? (p + 1) % matchCount : 0));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIdx((p) =>
        matchCount > 0 ? (p - 1 + matchCount) % matchCount : 0,
      );
      return;
    }
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape" && dropdownOpen) e.preventDefault();
      setSearchQuery("");
      setDropdownOpen(false);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!searchQuery.trim()) return;
      const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
      if (chosen) {
        selectCatalogItem(chosen);
      }
    }
  }

  async function handleSyncFullRecipes() {
    const failure = tr("No se pudieron actualizar las recetas.", "Could not update recipes.");
    setSyncingRecipes(true);
    try {
      const st = await api.ensureCraftingRecipes(true);
      setRecipesVersion((v) => v + 1);
      onNotify(
        st.warning || !st.total_recipes
          ? failure
          : isEs
            ? `Catálogo actualizado (${st.total_recipes.toLocaleString()} recetas).`
            : `Recipe catalog updated (${st.total_recipes.toLocaleString()} recipes).`,
      );
    } catch {
      onNotify(failure);
    } finally {
      setSyncingRecipes(false);
    }
  }

  // Resolved unit prices per material (inline override > live AODP quote)
  const materialBuyReferenceCity =
    craftingCity === HIDEOUT_LOCATION_ID ? hoBiome : craftingCity;
  const resolvedMaterialsPricing = useMemo(() => {
    const prices: Record<string, number> = {};
    const hints: Record<string, string | null> = {};
    if (!recipe) return { prices, hints };
    for (const mat of recipe.materials) {
      const auto = pickBestMaterialBuyPrice(
        quotesByItemId[mat.item_id],
        materialBuyReferenceCity,
      );
      const override = materialPriceOverrides[mat.item_id];
      prices[mat.item_id] = override !== undefined ? override : auto.price;
      hints[mat.item_id] = override !== undefined ? null : auto.city;
    }
    return { prices, hints };
  }, [
    recipe,
    quotesByItemId,
    materialBuyReferenceCity,
    materialPriceOverrides,
  ]);

  const autoSellInfo = useMemo(() => {
    if (!recipe) {
      return {
        price: 0,
        city: null,
        alternativeCity: null,
        alternativePrice: 0,
      };
    }
    return pickSellPriceForCity(
      quotesByItemId[recipe.item_id],
      sellCity,
      includeSetupFee,
    );
  }, [recipe, quotesByItemId, sellCity, includeSetupFee]);

  const effectiveSellUnitPrice =
    sellPriceOverride !== null ? sellPriceOverride : autoSellInfo.price;
  const missingSellPrice = effectiveSellUnitPrice <= 0;
  const alternativeSellCityValid = Boolean(
    autoSellInfo.alternativeCity &&
    autoSellInfo.alternativePrice > 0 &&
    (SELL_CITIES as readonly string[]).includes(autoSellInfo.alternativeCity),
  );

  const parsedRrrOverride = useMemo(() => {
    if (rrrOverrideStr === null) return null;
    const trimmed = rrrOverrideStr.trim().replace(",", ".");
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }, [rrrOverrideStr]);

  const parsedFocusOverride = useMemo(() => {
    if (focusOverrideStr === null) return null;
    const trimmed = focusOverrideStr.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }, [focusOverrideStr]);

  const cityQuotes = useMemo(() => {
    if (!recipe) return [];
    return SELL_CITIES.map((city) => ({
      city,
      unitPrice: pickSellPriceForCity(
        quotesByItemId[recipe.item_id],
        city,
        includeSetupFee,
      ).price,
    })).filter((quote) => quote.unitPrice > 0);
  }, [recipe, quotesByItemId, includeSetupFee]);

  const [calculation, setCalculation] = useState<{
    recipe: CraftingRecipe;
    report: CraftingProfitReport;
    quotes: typeof cityQuotes;
  } | null>(null);
  const [calculationFailed, setCalculationFailed] = useState(false);
  useEffect(() => {
    if (!recipe) return;
    let active = true;
    setCalculationFailed(false);
    void api
      .calculateCraftingProfit({
        crafts: craftsQty,
        amount_crafted: recipe.amount_crafted,
        item_value: recipe.item_value,
        base_focus_cost: recipe.base_focus_cost,
        total_fce: totalFce,
        focus_per_craft_override:
          parsedFocusOverride === null
            ? null
            : Math.max(0, Math.min(50000, Math.round(parsedFocusOverride))),
        recipe_silver_cost: recipe.silver_cost,
        crafting_city: craftingCity,
        island: island && craftingCity !== HIDEOUT_LOCATION_ID,
        bonus_city: recipe.bonus_city,
        bonus_pct: recipe.bonus_pct,
        ho_power_level: hoPowerLevel,
        ho_zone_quality: hoZoneQuality,
        ho_biome: hoBiome,
        daily_bonus_pct: 0,
        use_focus: useFocus,
        rrr_override_pct: parsedRrrOverride,
        station_fee_per_100: stationFeePer100,
        sell_unit_price_silver: effectiveSellUnitPrice,
        premium_tax: premiumTax,
        include_setup_fee: includeSetupFee,
        materials: recipe.materials.map(
          ({ item_id, quantity, returnable }) => ({
            item_id,
            quantity,
            returnable,
            unit_price_silver: resolvedMaterialsPricing.prices[item_id] ?? 0,
          }),
        ),
        journal: journalTier
          ? {
              tier: journalTier,
              fame_per_craft: journalFame,
              empty_price: emptyPrice,
              filled_price: filledPrice,
            }
          : null,
        comparison_prices: cityQuotes.map((quote) => quote.unitPrice),
      })
      .then((report) => {
        if (active) setCalculation({ recipe, report, quotes: cityQuotes });
      })
      .catch(() => {
        if (!active) return;
        setCalculation(null);
        setCalculationFailed(true);
      });
    return () => {
      active = false;
    };
  }, [
    recipe,
    craftsQty,
    totalFce,
    parsedFocusOverride,
    craftingCity,
    island,
    hoPowerLevel,
    hoZoneQuality,
    hoBiome,
    useFocus,
    parsedRrrOverride,
    stationFeePer100,
    effectiveSellUnitPrice,
    premiumTax,
    includeSetupFee,
    resolvedMaterialsPricing,
    journalTier,
    journalFame,
    emptyPrice,
    filledPrice,
    cityQuotes,
  ]);

  const profitReport =
    calculation?.recipe === recipe ? calculation.report : null;
  const sellCityComparisons = useMemo(() => {
    if (!calculation || !profitReport) return [];
    return calculation.quotes
      .map((quote, i) => ({
        ...quote,
        netProfit: profitReport.comparison_profits[i],
      }))
      .sort((a, b) => b.netProfit - a.netProfit);
  }, [profitReport, calculation]);

  const isHideoutMode = craftingCity === HIDEOUT_LOCATION_ID;
  const displayTitle =
    (isEs ? selectedNameEs : selectedNameEn) ||
    (isEs ? "Buscar objeto…" : "Search items…");
  const tr = (es: string, en: string) => (isEs ? es : en);
  const fmt = (n: number) => formatSilver(n, language);
  const decimal = (n: number) =>
    n.toLocaleString(isEs ? "es-ES" : "en-US", { maximumFractionDigits: 2 });
  const pct = (n: number) => decimal(n) + "%";
  const setMarket = (city: string) => {
    setSellCity(city);
    setSellPriceOverride(null);
  };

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
            className="wl-modal-surface tabular-nums z-[90] max-h-80 overflow-y-auto rounded-xl p-1.5"
          >
            {!searchQuery.trim() ? (
              <>
                <div className="px-3 py-2 text-[11px] text-zinc-400">
                  {tr("Recientes", "Recent")}
                </div>
                {recentCrafts.map((item, i) => (
                  <button
                    type="button"
                    key={item.baseId}
                    className={
                      "flex w-full items-center gap-2 rounded-md p-2 text-left text-[13px] hover:bg-elevated " +
                      (highlightIdx === i ? "bg-elevated" : "")
                    }
                    onMouseEnter={() => setHighlightIdx(i)}
                    onClick={() => handleSelectRecent(item)}
                  >
                    <AlbionItemIcon
                      itemId={buildEnchantedItemId(
                        item.baseId,
                        item.enchantment,
                      )}
                      size={32}
                    />
                    {isEs ? item.nameEs : item.nameEn}{" "}
                    {item.enchantment > 0 && "." + item.enchantment}
                  </button>
                ))}
              </>
            ) : catalogMatches.length === 0 ? (
              <div className="px-3 py-3 text-[12.5px] text-zinc-400">
                {isEs ? "Sin resultados." : "No matches."}
              </div>
            ) : (
              catalogMatches.map((item, idx) => {
                const primary = isEs ? item.name_es : item.name_en;
                const secondary = isEs ? item.name_en : item.name_es;
                const active = idx === highlightIdx;
                return (
                  <button
                    key={item.item_id}
                    type="button"
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => selectCatalogItem(item)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left ${
                      active
                        ? "bg-elevated text-zinc-50"
                        : "text-zinc-200 hover:bg-white/[0.05]"
                    }`}
                  >
                    <AlbionItemIcon
                      itemId={item.item_id}
                      size={32}
                      alt={primary}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="wrap-anywhere text-[13px] font-medium">
                        {primary}
                      </div>
                      {secondary &&
                        secondary !== primary &&
                        !isRawAlbionItemId(secondary) && (
                          <div className="wrap-anywhere text-[11px] text-zinc-400">
                            {secondary}
                          </div>
                        )}
                    </div>
                    {item.tier > 0 && (
                      <span className="tabular-nums shrink-0 rounded border border-white/[0.1] bg-canvas px-1.5 py-0.5 text-[10.5px] font-semibold text-zinc-200">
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

  const location = isHideoutMode ? "ho" : island ? "island" : "city";
  function changeLocation(next: string) {
    setIsland(next === "island");
    if (next === "ho") setCraftingCity(HIDEOUT_LOCATION_ID);
    else if (isHideoutMode) setCraftingCity(hoBiome);
  }
  const syncRecipes = (
    <button
      type="button"
      disabled={syncingRecipes}
      onClick={handleSyncFullRecipes}
      className="wl-btn-secondary flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
    >
      <RefreshCw size={13} />
      {syncingRecipes
        ? tr("Sincronizando…", "Syncing…")
        : tr("Actualizar recetas", "Update recipes")}
    </button>
  );

  const toggle = (label: string, value: boolean, update: (next: boolean) => void, note: string) => (
    <button type="button" role="switch" aria-checked={value} onClick={() => update(!value)}
      className="group flex items-center gap-2 text-left">
      <span className="flex h-5 w-9 shrink-0 items-center rounded-full bg-white/15 p-1 group-aria-checked:bg-white">
        <span className="size-3 rounded-full bg-white motion-safe:transition-transform group-aria-checked:translate-x-4 group-aria-checked:bg-slate-950" />
      </span>
      <span className="font-semibold text-zinc-100">
        {label}
        <span className="block text-xs font-medium text-zinc-400">{note}</span>
      </span>
    </button>
  );

  const r = recipeLoading ? null : profitReport;
  const controls = (
    <section className="grid gap-5 border-b border-white/[0.08] pb-4 text-[13px] lg:grid-cols-2">
      <div className="min-w-0 space-y-3">
        <div className="flex min-w-0 items-center gap-3">
          <AlbionItemIcon itemId={targetItemId} size={56} className="border-0! bg-transparent!" alt={displayTitle} />
          <div className="grid min-w-0 flex-1 items-center gap-1">
            <h2 className="font-display truncate text-lg leading-tight font-semibold text-white">
              {displayTitle}
            </h2>
            <div ref={searchInputWrapRef} className="relative">
              <Search
                className="pointer-events-none absolute top-2.5 left-3 text-zinc-400"
                size={15}
              />
              <input
                className={control + " block pr-9 pl-9 text-[15px] font-medium"}
                value={searchQuery}
                placeholder={tr("Buscar un objeto para craftear…", "Search for an item to craft…")}
                aria-label={tr("Buscar objeto", "Search items")}
                title={displayTitle}
                autoComplete="off"
                onKeyDown={handleSearchKeyDown}
                onFocus={() => {
                  setDropdownOpen(true);
                  setHighlightIdx(0);
                }}
                onClick={() => setDropdownOpen(true)}
                onChange={(event) => {
                  setSearchQuery(event.target.value);
                  setDropdownOpen(true);
                  setHighlightIdx(0);
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label={tr("Limpiar búsqueda", "Clear search")}
                  className="absolute top-2.5 right-3 text-zinc-400"
                  onClick={() => {
                    setSearchQuery("");
                    setDropdownOpen(false);
                  }}
                >
                  <X size={15} />
                </button>
              )}
              {autocompletePortal}
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <span>Tier</span>
            <div className={segment + " h-9"} role="group" aria-label="Tier">
              {TIERS.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={choice + " px-1!"}
                  aria-pressed={t === activeTier}
                  onClick={() => handleTierSwitch(t)}
                >
                  T{t}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <span>{tr("Encantamiento", "Enchantment")}</span>
            <div
              className={segment + " h-9"}
              role="group"
              aria-label={tr("Encantamiento", "Enchantment")}
            >
              {ENCHANTS.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={choice + " px-1!"}
                  disabled={n > maxEnchant}
                  aria-pressed={n === effectiveEnchantment}
                  onClick={() => setEnchantment(n)}
                >
                  .{n}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="crafts">{tr("Cantidad", "Quantity")}</label>
          <div className="flex h-9 min-w-0 items-center justify-end gap-1">
            <div className="flex h-full min-w-0 items-center rounded-lg border border-white/[0.08] bg-inset">
              <button
                type="button"
                aria-label={tr("Restar", "Decrease")}
                className="p-2 text-zinc-400 hover:text-white"
                disabled={craftsQty <= 1}
                onClick={() => setCraftsQty(craftsQty - 1)}
              >
                <Minus size={13} />
              </button>
              <input
                id="crafts"
                type="number"
                min={1}
                max={9999}
                value={qtyDraft ?? craftsQty}
                className="no-spinners min-w-0 w-12 text-center font-semibold"
                onBlur={() => setQtyDraft(null)}
                onChange={(e) => {
                  const qty = integer(e.target.value, 9999, 1);
                  setQtyDraft(e.target.value ? String(qty) : "");
                  setCraftsQty(qty);
                }}
              />
              <button
                type="button"
                aria-label={tr("Sumar", "Increase")}
                className="p-2 text-zinc-400 hover:text-white"
                disabled={craftsQty >= 9999}
                onClick={() => setCraftsQty(craftsQty + 1)}
              >
                <Plus size={13} />
              </button>
            </div>
            <div className={segment + " h-full shrink-0"}>
              {QUICK_QUANTITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={choice}
                  aria-pressed={craftsQty === q}
                  onClick={() => setCraftsQty(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {toggle(tr("Usar Foco", "Use Focus"), useFocus, setUseFocus,
            !r ? "—" : !r.has_returnable_materials ? tr("Sin retorno", "No returns")
              : (parsedRrrOverride === null ? tr("Retorno", "Return") : "Manual") +
                " · " + pct(r.effective_rrr_pct) + (useFocus ? " · " + fmt(r.total_focus_used) + tr(" de Foco", " Focus") : ""))}
          {toggle("Premium", premiumTax, setPremiumTax,
            r ? tr("Impuesto", "Tax") + " · " + pct(r.market_tax_pct) : "—")}
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              className="wl-btn-primary inline-flex h-9 items-center gap-2 rounded-lg px-4 text-[13px] font-semibold"
              disabled={!recipe || recipeLoading || fetchingPrices || !!cooldownRemaining}
              onClick={() => recipe && void fetchBatchedPrices(recipe, server, true)}
            >
              <RefreshCw size={15} />
              {tr("Actualizar precios", "Refresh prices")}
              {cooldownRemaining > 0 && ` · ${cooldownRemaining} s`}
            </button>
            <span className="text-xs text-zinc-400" role="status">
              {fetchingPrices
                ? tr("Consultando precios…", "Checking prices…")
                : lastUpdatedLabel}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span>{tr("Lugar", "Location")}</span>
          <div className={segment + " flex-1"} role="group" aria-label={tr("Lugar", "Location")}>
            {([
              ["city", tr("Ciudad real", "Royal city"), Castle],
              ["island", tr("Isla", "Island"), TreePalm],
              ["ho", tr("Escondite (HO)", "Hideout (HO)"), Tent],
            ] as const).map(([key, label, Icon]) => (
              <button type="button" key={key} aria-pressed={location === key}
                onClick={() => changeLocation(key)}
                className={choice + " flex h-8 items-center justify-center gap-1 whitespace-nowrap"}>
                <Icon size={14} />{label}
              </button>
            ))}
          </div>
        </div>
        {isHideoutMode ? (
          <div className="grid grid-cols-3 items-end gap-3">
            <label className={field}>
              {tr("Bioma", "Biome")}
              <select
                aria-label={tr("Bioma", "Biome")}
                value={hoBiome}
                className={control}
                onChange={(e) => setHoBiome(e.target.value)}
              >
                {HO_BIOMES.map((b) => (
                  <option key={b.city} value={b.city}>
                    {isEs ? b.labelEs : b.labelEn}
                  </option>
                ))}
              </select>
            </label>
            <label className={field}>
              {tr("Poder del escondite", "Hideout power")}
              <select
                className={control}
                value={hoPowerLevel}
                onChange={(e) => setHoPowerLevel(+e.target.value)}
              >
                {HO_POWER_LEVELS.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className={field}>
              {tr("Calidad de zona", "Zone quality")}
              <select
                className={control}
                value={hoZoneQuality}
                onChange={(e) => setHoZoneQuality(+e.target.value)}
              >
                {HO_ZONE_QUALITIES.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <label className={field}>
            <span className="flex justify-between gap-2">
              {tr("Ciudad", "City")}
              {recipe?.bonus_city && recipe.bonus_pct > 0 && !recipeLoading && (
                <span>{tr("Bono de crafteo", "Crafting bonus")} · {recipe.bonus_city} +{pct(recipe.bonus_pct)}</span>
              )}
            </span>
            <select
              aria-label={tr("Ciudad de crafteo", "Crafting city")}
              value={craftingCity}
              className={control}
              onChange={(e) => setCraftingCity(e.target.value)}
            >
              {CRAFTING_CITIES.map((city) => (
                <option key={city} value={city}>
                  {city}
                  {recipe?.bonus_city === city && recipe.bonus_pct > 0 &&
                    " · +" + recipe.bonus_pct + "%"}
                </option>
              ))}
            </select>
          </label>
        )}
        {isHideoutMode && (
          <p className="text-xs text-zinc-400">{tr("Según el mapa de tu zona negra", "Check your Black Zone map")}</p>
        )}
      </div>
    </section>
  );

  if (!recipe || !r) {
    return (
      <div className="space-y-5 tabular-nums">
        {controls}
        <div
          role="status"
          className="flex flex-col items-center justify-center gap-3 py-10 text-zinc-400"
        >
          {recipeLoading || (recipe && !calculationFailed) ? (
            tr("Cargando receta…", "Loading recipe…")
          ) : (
            <>
              <h3 className="text-lg font-semibold text-zinc-100">
                {calculationFailed
                  ? tr(
                      "No se pudo calcular la ganancia",
                      "Could not calculate profit",
                    )
                  : tr("Sin receta disponible", "No recipe available")}
              </h3>
              <p>
                {tr(
                  "Prueba otro objeto o actualiza las recetas.",
                  "Try another item or update recipes.",
                )}
              </p>
              {syncRecipes}
            </>
          )}
        </div>
      </div>
    );
  }

  const configRow = "grid grid-cols-2 gap-4 lg:grid-cols-4";
  const priced = r.materials.every((m) => m.unit_price_silver > 0);
  const ready = priced && !missingSellPrice;
  const profitTone = (value: number) =>
    value > 0 ? "text-[#52B788]" : value < 0 ? "text-[#D9535F]" : "text-zinc-100";
  const tone = profitTone(ready ? r.net_profit : 0);
  const profit = ready ? fmt(r.net_profit) : "—";
  const markets = [
    ...sellCityComparisons,
    ...SELL_CITIES.filter((city) => !sellCityComparisons.some((q) => q.city === city))
      .map((city) => ({ city, unitPrice: null, netProfit: null })),
  ];
  const breakdown = [
    [tr("Venta estimada", "Estimated sales") + " · " + fmt(r.total_output_units) + tr(" uds.", " units"),
      missingSellPrice ? "—" : fmt(r.gross_revenue_silver)],
    [tr("Coste real tras devolución", "Cost after returns"), priced ? fmt(-r.total_cost_silver) : "—"],
    [tr("Impuesto de mercado", "Market tax") + " · " + pct(r.market_tax_pct) +
      (r.setup_fee_pct ? tr(" + orden ", " + setup ") + pct(r.setup_fee_pct) : ""),
      missingSellPrice ? "—" : fmt(-r.tax_and_setup_silver)],
  ];
  const tableGrid = "grid grid-cols-[minmax(0,1fr)_70px_120px_100px] items-center gap-3 px-4 text-right 2xl:px-6";
  const buttonTitle = tr("Recuperar precio de mercado", "Restore market price");
  return (
    <div className="space-y-5 pb-5 tabular-nums">
      {controls}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="min-w-0 space-y-5 xl:col-span-7">
          <section className={panel + " grid gap-4 p-4 sm:grid-cols-[1fr_auto]"}>
            <div>
              <h3 className={heading}>{tr("Ganancia neta", "Net profit")} · {sellCity}</h3>
              <div title={profit} className={"font-display my-3 text-3xl font-bold xl:text-4xl " + tone}>
                {ready && Math.abs(r.net_profit) >= 1000000000 ? formatCompactSilver(r.net_profit, language) : profit}
              </div>
              <span className="text-sm text-zinc-400">
                {ready ? fmt(r.net_profit_per_item) + tr(" plata por unidad", " silver per unit")
                  : !priced ? tr("Faltan precios de materiales", "Missing material prices")
                  : tr("Falta el precio de venta", "Missing sell price")}
              </span>
            </div>
            <dl className="min-w-56 space-y-2">
              {[
                [tr("Rentabilidad", "Return"), ready && r.total_cost_silver ? pct(r.roi_percent) : "—"],
                [tr("Precio de equilibrio", "Break-even price"), priced ? fmt(r.break_even_sell_price) : "—"],
                ...(useFocus && ready && r.silver_per_focus !== null
                  ? [[tr("Plata por Foco", "Silver per Focus"), decimal(r.silver_per_focus)]] : []),
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-sm text-zinc-400">{label}</dt>
                  <dd className="font-display text-lg font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="col-span-full flex flex-wrap items-center gap-3 border-t border-white/[0.08] pt-3 text-xs">
              <label className="flex shrink-0 items-center gap-3 font-semibold">
                {tr("Venta en ", "Sell in ")}
                {sellCity}
                <SilverInput
                  language={language}
                  value={effectiveSellUnitPrice}
                  onChange={setSellPriceOverride}
                  ariaLabel={tr("Precio de venta unitario", "Unit sell price")}
                  className="wl-input h-9 w-40 rounded-lg px-3 text-right font-semibold"
                  placeholder={tr("Precio por unidad", "Unit price")}
                />
              </label>
              {sellPriceOverride !== null && (
                <button
                  type="button"
                  className="text-zinc-400 hover:text-white"
                  title={buttonTitle}
                  aria-label={buttonTitle}
                  onClick={() => setSellPriceOverride(null)}
                >
                  <RotateCcw size={14} />
                </button>
              )}
              <span className="text-zinc-400">
                {missingSellPrice
                  ? tr(
                      "Añade un precio para calcular la ganancia.",
                      "Enter a price to calculate profit.",
                    )
                  : tr("plata por unidad", "silver per unit")}
              </span>
              {missingSellPrice && alternativeSellCityValid && (
                <button
                  type="button"
                  className="shrink-0 text-zinc-200 underline underline-offset-4"
                  onClick={() => setMarket(autoSellInfo.alternativeCity!)}
                >
                  {autoSellInfo.alternativeCity} ·{" "}
                  {fmt(autoSellInfo.alternativePrice)}
                </button>
              )}
            </div>
          </section>
          <section className={panel + " flex flex-col"}>
            <header className="flex items-center justify-between gap-3 px-4 py-3 2xl:px-6 2xl:py-5">
              <h3 className={heading}>
                {tr("Materiales a comprar", "Materials to buy")}
              </h3>
              <span
                className="rounded-full bg-white/[0.06] px-3 py-1 text-[11px] font-semibold text-zinc-200"
                title={String(r.effective_rrr_pct) + "%"}
              >
                {parsedRrrOverride !== null
                  ? tr("Retorno manual", "Manual return")
                  : tr("Retorno", "Return")}{" "}
                · {pct(r.effective_rrr_pct)}
              </span>
            </header>
            <div
              className={
                tableGrid +
                " bg-inset py-2 text-[11px] font-medium text-zinc-400 2xl:py-3 2xl:text-xs"
              }
            >
              <span aria-hidden="true" />
              <span>{tr("Cantidad", "Quantity")}</span>
              <span>{tr("Precio unitario", "Unit price")}</span>
              <span>Subtotal</span>
            </div>
            <ul className="flex flex-col divide-y divide-white/[0.08]">
              {r.materials.map((m, i) => {
                const mat = recipe.materials[i];
                const label = isEs ? mat.name_es : mat.name_en;
                // The bundled catalog falls back to a humanized ID for some artifacts.
                const name = /^T[4-8] Artefact /i.test(label)
                  ? tr("Artefacto T", "Artifact T") + parseItemTier(m.item_id)
                  : label;
                const manual = materialPriceOverrides[m.item_id] !== undefined;
                const city = resolvedMaterialsPricing.hints[m.item_id];
                return (
                  <li
                    key={m.item_id + i}
                    className={
                      tableGrid + " py-2 text-[13px] 2xl:py-3 2xl:text-sm"
                    }
                  >
                    <div className="flex min-w-0 items-center gap-2.5 text-left">
                      <AlbionItemIcon size={56} itemId={m.item_id} alt={name} />
                      <div className="min-w-0">
                        <div className="leading-snug font-semibold wrap-anywhere" title={name}>
                          {name}
                        </div>
                        <span className="text-[11px] text-zinc-400">
                          {manual
                            ? "Manual"
                            : city || tr("Sin precio", "No price")}
                          {!m.returnable && tr(" · Sin retorno", " · No returns")}
                        </span>
                      </div>
                    </div>
                    <span>
                    {fmt(m.raw_total_qty)}
                    <span className="block text-[11px] text-zinc-400">
                      {tr("Uso", "Used")} · {decimal(m.effective_qty)}
                    </span>
                  </span>
                  <div className="flex min-w-0 items-center gap-1">
                      {manual && (
                        <button
                          type="button"
                          title={buttonTitle}
                          aria-label={buttonTitle + " · " + name}
                          className="text-zinc-400 hover:text-white"
                          onClick={() =>
                            setMaterialPriceOverrides((prev) => {
                              const next = { ...prev };
                              delete next[m.item_id];
                              return next;
                            })
                          }
                        >
                          <RotateCcw size={13} />
                        </button>
                      )}
                      <SilverInput
                        language={language}
                        value={resolvedMaterialsPricing.prices[m.item_id] ?? 0}
                        ariaLabel={tr("Precio de ", "Price of ") + name}
                        placeholder={tr("Añadir", "Add")}
                        className={control + " text-right"}
                        onChange={(v) =>
                          setMaterialPriceOverrides((prev) => ({
                            ...prev,
                            [m.item_id]: v,
                          }))
                        }
                      />
                    </div>
                    <span className="font-display font-semibold">
                      {m.unit_price_silver ? fmt(m.subtotal_silver) : "—"}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center justify-between border-t border-white/[0.08] px-4 py-3 text-[13px] 2xl:px-6 2xl:py-5">
              <span className="text-zinc-300">
                {tr("Coste de materiales tras devolución", "Cost after returns")}
              </span>
              <strong className="font-display text-[17px]">
                {priced ? fmt(r.materials_cost_silver) : "—"}
              </strong>
            </div>
          </section>
        </div>
        <div className="min-w-0 space-y-5 xl:col-span-5">
          <section className={panel + " p-4"}>
            <h3 className={heading}>{tr("Mejores ciudades para vender", "Best cities to sell in")}</h3>
            <div className="flex items-center gap-2 px-2 py-2 text-xs text-zinc-400">
              <span>{includeSetupFee ? tr("Orden de venta", "Sell order") : tr("Venta instantánea", "Instant sale")}</span>
              <span className="ml-auto">{tr("Precio unitario", "Unit price")}</span>
              <span className="min-w-24 text-right">{tr("Ganancia", "Profit")}</span>
            </div>
            <div className="divide-y divide-white/[0.06]">
              {markets.map((c, i) => (
                <button type="button" key={c.city} onClick={() => setMarket(c.city)}
                  aria-pressed={sellPriceOverride === null && c.city === sellCity}
                  className={"flex w-full items-center gap-2 px-2 hover:bg-elevated aria-pressed:bg-white/10 aria-pressed:text-white " +
                    (i === 0 && priced && c.netProfit !== null
                      ? "rounded-lg bg-white/[0.06] py-3 text-base font-semibold text-white"
                      : "py-1.5 text-[13px] text-zinc-300")}>
                  <span className="w-5 font-display">{priced && c.netProfit !== null ? "#" + (i + 1) : "—"}</span>
                  {c.city}
                  <span className="ml-auto text-zinc-400">{c.unitPrice ? fmt(c.unitPrice) : tr("Sin precio", "No quote")}</span>
                  <strong className={"min-w-24 text-right " + profitTone(priced && c.netProfit !== null ? c.netProfit : 0)}>
                    {priced && c.netProfit !== null ? fmt(c.netProfit) : "—"}
                  </strong>
                </button>
              ))}
            </div>
          </section>
          <section className={panel + " flex flex-col px-4 2xl:px-6"}>
            <header className="flex items-center justify-between gap-3 border-b border-white/[0.08] py-3 2xl:py-3">
              <h3 className={heading}>
                {tr("Resumen económico", "Economic summary")}
              </h3>
              <span className="text-xs text-zinc-400">{sellCity}</span>
            </header>
            <dl className="flex flex-1 flex-col justify-between gap-2 py-3 text-[13px] 2xl:gap-2 2xl:text-sm">
              {breakdown.map(([label, value]) => (
                <div
                  key={label}
                  className="flex items-baseline justify-between gap-3"
                >
                  <dt className="text-zinc-400">{label}</dt>
                  <dd className="font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex items-center justify-between border-t border-white/[0.08] py-4 font-semibold">
              {tr("Ganancia neta", "Net profit")}
              <span className={"font-display text-xl " + tone}>{profit}</span>
            </div>
            {journalTier > 0 && (
              <p className="pb-3 text-xs text-zinc-400">
                {tr("Diarios llenos", "Filled journals")} · {fmt(r.journal_yield)} · {fmt(r.journal_profit)} {tr("plata", "silver")}
              </p>
            )}
          </section>
        </div>
      </div>
      <section>
        <div className="flex items-center border-t border-white/[0.08] py-1 text-xs">
          <button
            type="button"
            className="text-zinc-400 hover:text-white flex h-9 shrink-0 items-center gap-2 rounded-lg px-3"
            aria-controls="craft-settings"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <SlidersHorizontal size={14} />
            {tr("Opciones avanzadas", "Advanced settings")}
            <ChevronDown
              className={
                "wl-slide " + (expanded ? "[transform:rotate(180deg)]" : "")
              }
              size={14}
            />
          </button>
        </div>
        <div
          id="craft-settings"
          hidden={!expanded}
          className="wl-animate-card mb-4 space-y-2 border-y border-white/[0.08] py-2.5 2xl:space-y-5 2xl:py-5"
        >
          <div className="grid grid-cols-3 gap-4 2xl:gap-6">
            <label className={field}>
              {tr(
                "Eficiencia total del foco",
                "Total focus cost efficiency",
              )}
              <input
                type="number"
                min={0}
                max={1000000}
                className={control}
                value={totalFce || ""}
                placeholder="0"
                onChange={(e) => {
                  setTotalFce(integer(e.target.value, 1000000));
                  setFocusOverrideStr(null);
                }}
              />
            </label>
            <label className={field}>
              {tr("Foco por crafteo", "Focus per craft")}
              <input
                type="number"
                min={0}
                max={50000}
                className={control}
                value={focusOverrideStr ?? ""}
                placeholder={fmt(r.focus_per_craft)}
                onChange={(e) =>
                  setFocusOverrideStr(
                    e.target.value
                      ? String(integer(e.target.value, 50000))
                      : null,
                  )
                }
              />
            </label>
            <label className={field}>
              {tr(
                "Estación · plata por 100 de nutrición",
                "Station · silver per 100 nutrition",
              )}
              <input
                type="number"
                min={0}
                max={9999}
                className={control}
                value={stationFeePer100 || ""}
                placeholder="0"
                onChange={(e) =>
                  setStationFeePer100(integer(e.target.value, 9999))
                }
              />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <label className={field}>
              {tr("Retorno manual (%)", "Manual return rate (%)")}
              <input
                type="number"
                min={0}
                max={80}
                step={0.01}
                disabled={!r.has_returnable_materials}
                value={rrrOverrideStr ?? ""}
                placeholder={
                  tr("Automático", "Automatic") + " · " + pct(r.effective_rrr_pct)
                }
                className={control}
                onChange={(e) =>
                  setRrrOverrideStr(
                    e.target.value
                      ? String(Math.min(80, Math.max(0, +e.target.value)))
                      : null,
                  )
                }
              />
            </label>
            <label className={field}>
              {tr("Ciudad de venta", "Sell city")}
              <select
                className={control}
                value={sellCity}
                onChange={(e) => setMarket(e.target.value)}
              >
                {SELL_CITIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          <label className={field}>
            {tr("Tipo de venta", "Sale type")}
            <select
              value={includeSetupFee ? "order" : "instant"}
              className={control}
              onChange={(e) => {
                setIncludeSetupFee(e.target.value === "order");
                setSellPriceOverride(null);
              }}
            >
              <option value="order">
                {tr("Orden de venta · 2,5%", "Sell order · 2.5%")}
              </option>
              <option value="instant">
                {tr("Venta instantánea", "Instant sale")}
              </option>
            </select>
          </label>
        </div>
        {isHideoutMode && (
          <div className="col-span-2 flex self-end gap-6 pb-2.5 text-xs text-zinc-400">
            <span>Base · {pct(r.ho_generalist_pct)}</span>
            <span>
              {tr("Especialidad", "Specialty")} · {pct(r.ho_specialist_pct)}
            </span>
            <span>
              {tr("Calidad", "Quality")} · {pct(r.ho_quality_pct)}
            </span>
          </div>
          )}
          <div className={configRow}>
            <label className={field}>
              {tr("Diario de trabajador", "Laborer journal")}
              <select
                className={control}
                value={journalTier}
                onChange={(e) => {
                  setJournalTier(+e.target.value);
                  setEmptyPrice(0);
                  setFilledPrice(0);
                }}
              >
                <option value={0}>{tr("Sin diario", "No journal")}</option>
                {TIERS.map((t) => (
                  <option key={t} value={t}>
                    T{t}
                  </option>
                ))}
              </select>
            </label>
            {journalTier > 0 ? (
              <>
                <label className={field}>
                  {tr("Fama del diario por crafteo", "Journal fame per craft")}
                  <input
                    type="number"
                    min={0}
                    className={control}
                    value={journalFame || ""}
                    placeholder="0"
                    onChange={(e) =>
                      setJournalFame(integer(e.target.value, 1000000000))
                    }
                  />
                </label>
                <label className={field}>
                  {tr("Precio del diario vacío", "Empty journal price")}
                  <SilverInput
                    language={language}
                    value={emptyPrice}
                    className={control}
                    onChange={setEmptyPrice}
                  />
                </label>
                <label className={field}>
                  {tr("Precio del diario lleno", "Filled journal price")}
                  <SilverInput
                    language={language}
                    value={filledPrice}
                    className={control}
                    onChange={setFilledPrice}
                  />
                </label>
              </>
            ) : (
              <span className="col-span-3 self-end pb-2.5 text-xs text-zinc-400">
                {tr(
                  "Elige un tier para incluir la ganancia de los diarios.",
                  "Choose a journal tier to include journal income.",
                )}
              </span>
            )}
          </div>
          <div className="flex items-center justify-between gap-4 text-xs text-zinc-400">
            <span>
              {tr("Bono de producción", "Production bonus")} ·{" "}
              {pct(r.total_production_bonus_pct)}
              {!isHideoutMode && recipe.bonus_pct > 0 && recipe.bonus_city &&
                " · " +
                  tr("Especialidad de ", "Specialty in ") +
                  recipe.bonus_city}
            </span>
            {syncRecipes}
          </div>
        </div>
      </section>
    </div>
  );
}
