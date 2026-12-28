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
  AlertCircle,
  AlertTriangle,
  Clock,
  Flame,
  Hammer,
  Info,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { SilverInput } from "./SilverInput";
import { Panel } from "./ui";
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
import { formatCompactSilver, formatSilver, serverLabel } from "../lib/i18n";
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
    labelEs: "Pantano / Thetford",
    labelEn: "Swamp / Thetford",
  },
  {
    city: "Lymhurst",
    labelEs: "Bosque / Lymhurst",
    labelEn: "Forest / Lymhurst",
  },
  {
    city: "Bridgewatch",
    labelEs: "Estepa / Bridgewatch",
    labelEn: "Steppe / Bridgewatch",
  },
  {
    city: "Martlock",
    labelEs: "Tierras Altas / Martlock",
    labelEn: "Highlands / Martlock",
  },
  {
    city: "Fort Sterling",
    labelEs: "Montaña / Fort Sterling",
    labelEn: "Mountain / Fort Sterling",
  },
] as const;

const HO_POWER_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const HO_ZONE_QUALITIES = [1, 2, 3, 4, 5, 6] as const;
const DAILY_BONUS_OPTIONS = [0, 10, 20] as const;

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
  hoPowerLevel: number;
  hoZoneQuality: number;
  hoBiome: string;
  dailyBonusPct: number;
  stationFeePer100: number;
  sellCity: string;
  premiumTax: boolean;
  includeSetupFee: boolean;
  craftsQty: number;
}

const DEFAULT_CRAFTING_PREFS: CraftingPrefs = {
  craftingCity: "Lymhurst",
  hoPowerLevel: 5,
  hoZoneQuality: 3,
  hoBiome: "Lymhurst",
  dailyBonusPct: 0,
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
    const daily =
      typeof parsed.dailyBonusPct === "number" &&
      Number.isFinite(parsed.dailyBonusPct)
        ? Math.min(50, Math.max(0, Math.round(parsed.dailyBonusPct)))
        : 0;
    return {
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
      dailyBonusPct: daily,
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

function formatBonusPct(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2).replace(/0$/, "");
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

/**
 * Smooth requestAnimationFrame rolling number hook (ease-out cubic).
 * Respects prefers-reduced-motion automatically.
 */
function useAnimatedNumber(target: number, durationMs = 320): number {
  const safeTarget = Number.isFinite(target) ? target : 0;
  const [display, setDisplay] = useState<number>(safeTarget);
  const currentRef = useRef<number>(safeTarget);

  useEffect(() => {
    const startValue = currentRef.current;
    if (Math.abs(safeTarget - startValue) < 0.001) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion || durationMs <= 0) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }

    let frameId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = startValue + (safeTarget - startValue) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        frameId = requestAnimationFrame(tick);
      } else {
        currentRef.current = safeTarget;
        setDisplay(safeTarget);
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [safeTarget, durationMs]);

  return display;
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

  const [selectedBaseId, setSelectedBaseId] = useState<string>(
    initialItem?.baseId ? stripEnchantmentFromItemId(initialItem.baseId) : "",
  );
  const [selectedNameEs, setSelectedNameEs] = useState<string>(
    initialItem?.nameEs ?? "",
  );
  const [selectedNameEn, setSelectedNameEn] = useState<string>(
    initialItem?.nameEn ?? "",
  );
  const [enchantment, setEnchantment] = useState<number>(
    initialItem?.enchantment ?? 0,
  );
  const [recentCrafts, setRecentCrafts] = useState<RecentCraftItem[]>(() =>
    loadRecentCrafts(),
  );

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
  const [dailyBonusPct, setDailyBonusPct] = useState<number>(
    initialPrefs.dailyBonusPct,
  );
  const [customDailyBonusStr, setCustomDailyBonusStr] = useState<string>(() =>
    initialPrefs.dailyBonusPct === 0 ||
    initialPrefs.dailyBonusPct === 10 ||
    initialPrefs.dailyBonusPct === 20
      ? ""
      : String(initialPrefs.dailyBonusPct),
  );
  const [island, setIsland] = useState(false);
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
      craftingCity,
      hoPowerLevel,
      hoZoneQuality,
      hoBiome,
      dailyBonusPct,
      stationFeePer100,
      sellCity,
      premiumTax,
      includeSetupFee,
      craftsQty,
    });
  }, [
    craftingCity,
    hoPowerLevel,
    hoZoneQuality,
    hoBiome,
    dailyBonusPct,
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

  const searchBoxRef = useRef<HTMLDivElement>(null);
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

  const showAutocomplete = dropdownOpen && searchQuery.trim().length > 0;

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
        !searchBoxRef.current?.contains(target) &&
        !dropdownPortalRef.current?.contains(target)
      ) {
        setDropdownOpen(false);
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
          if (found.bonus_city) {
            setCraftingCity((prev) =>
              prev === HIDEOUT_LOCATION_ID ? prev : found.bonus_city!,
            );
          }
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
        setMaterialPriceOverrides({});
        setSellPriceOverride(null);
        setCooldownRemaining(
          res.rate_limited ? Math.max(0, res.cooldown_secs || 5) : 0,
        );

        const nowTime = new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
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
      } catch (err) {
        if (seq === priceFetchSeqRef.current) {
          onNotifyRef.current(String(err));
        }
      } finally {
        if (seq === priceFetchSeqRef.current) {
          setFetchingPrices(false);
        }
      }
    },
    [isEs],
  );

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

  async function handleTierSwitch(nextTier: number) {
    const candidate = replaceItemTier(selectedBaseId, nextTier);
    if (!candidate || candidate === selectedBaseId) return;
    setSelectedBaseId(candidate);
    setSellPriceOverride(null);
    setMaterialPriceOverrides({});
    try {
      const hit = await api.lookupCatalogItem(candidate);
      if (hit) {
        setSelectedNameEs(hit.name_es.replace(/\s+\.[1-4]$/, ""));
        setSelectedNameEn(hit.name_en.replace(/\s+\.[1-4]$/, ""));
      }
    } catch {
      /* ignore */
    }
  }

  function handleSelectRecent(item: RecentCraftItem) {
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
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIdx((p) =>
        catalogMatches.length > 0 ? (p + 1) % catalogMatches.length : 0,
      );
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIdx((p) =>
        catalogMatches.length > 0
          ? (p - 1 + catalogMatches.length) % catalogMatches.length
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
      const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
      if (chosen) {
        selectCatalogItem(chosen);
      }
    }
  }

  async function handleSyncFullRecipes() {
    setSyncingRecipes(true);
    try {
      const st = await api.ensureCraftingRecipes(true);
      setRecipesVersion((v) => v + 1);
      onNotify(
        st.warning
          ? st.warning
          : isEs
            ? `Catálogo oficial sincronizado (${st.total_recipes.toLocaleString()} recetas).`
            : `Official recipe catalog synced (${st.total_recipes.toLocaleString()} recipes).`,
      );
    } catch (err) {
      onNotify(String(err));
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
        daily_bonus_pct: dailyBonusPct,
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
    dailyBonusPct,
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

  const bestSellComparisonCity = sellCityComparisons[0]?.city ?? null;
  const isHideoutMode = craftingCity === HIDEOUT_LOCATION_ID;
  const hasReturnableMaterials = profitReport?.has_returnable_materials ?? true;
  const defaultFocusEstimate = profitReport?.focus_per_craft ?? 0;
  const hoBiomeMatchesRecipe = isHideoutMode && profitReport?.city_bonus_active;
  const recipeHasHoBiome = Boolean(
    recipe?.bonus_city &&
    HO_BIOMES.some(
      (b) => b.city.toLowerCase() === recipe.bonus_city!.toLowerCase(),
    ),
  );
  const hoGeneralistPct = profitReport?.ho_generalist_pct ?? 0;
  const hoSpecialistPowerPct = profitReport?.ho_specialist_pct ?? 0;
  const hoQualityPct = profitReport?.ho_quality_pct ?? 0;

  const displayTitle = useMemo(() => {
    const base = isEs ? selectedNameEs : selectedNameEn;
    if (
      supportsEnchant &&
      effectiveEnchantment > 0 &&
      !base.endsWith(`.${effectiveEnchantment}`)
    ) {
      return `${base} .${effectiveEnchantment}`;
    }
    return base;
  }, [
    isEs,
    selectedNameEs,
    selectedNameEn,
    supportsEnchant,
    effectiveEnchantment,
  ]);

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
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "bg-[#161619] text-zinc-50"
                        : "text-zinc-200 hover:bg-white/[0.05]"
                    }`}
                  >
                    <AlbionItemIcon
                      itemId={item.item_id}
                      size={32}
                      alt={primary}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium">
                        {primary}
                      </div>
                      {secondary &&
                        secondary !== primary &&
                        !isRawAlbionItemId(secondary) && (
                          <div className="truncate text-[11px] text-zinc-400">
                            {secondary}
                          </div>
                        )}
                    </div>
                    {item.tier > 0 && (
                      <span className="tabular-nums shrink-0 rounded border border-white/[0.1] bg-[#09090B] px-1.5 py-0.5 text-[10.5px] font-semibold text-zinc-200">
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

  const isProfitable = (profitReport?.net_profit ?? 0) >= 0;

  const missingPriceMaterials = useMemo(() => {
    if (!recipe || !profitReport) return [];
    return recipe.materials.filter(
      (_, idx) => (profitReport.materials[idx]?.unit_price_silver ?? 0) <= 0,
    );
  }, [recipe, profitReport]);

  const animatedNetProfit = useAnimatedNumber(profitReport?.net_profit ?? 0);
  const animatedRoiPct = useAnimatedNumber(profitReport?.roi_percent ?? 0);
  const animatedProfitPerUnit = useAnimatedNumber(
    profitReport?.net_profit_per_item ?? 0,
  );
  const animatedTotalCost = useAnimatedNumber(
    profitReport?.total_cost_silver ?? 0,
  );
  const animatedNetRevenue = useAnimatedNumber(
    profitReport?.net_revenue_silver ?? 0,
  );
  const animatedSilverPerFocus = useAnimatedNumber(
    profitReport?.silver_per_focus ?? 0,
  );

  if (!selectedBaseId) {
    return (
      <div className="space-y-6 py-4">
        <div className="w-full max-w-2xl space-y-4">
          <div className="space-y-1">
            <h3 className="font-display text-lg font-semibold tracking-[-0.02em] text-zinc-100">
              {isEs ? "Calculadora de crafteo" : "Crafting calculator"}
            </h3>
            <p className="text-[13px] text-zinc-400">
              {isEs
                ? "Busca cualquier objeto crafteable para consultar materiales, retorno por ciudad y ganancia neta."
                : "Search any craftable item to calculate materials, city return rate, and net profit."}
            </p>
          </div>

          <div ref={searchBoxRef} className="relative">
            <div ref={searchInputWrapRef} className="relative">
              <Search className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-zinc-400" />
              <input
                value={searchQuery}
                autoFocus
                onFocus={() => {
                  setDropdownOpen(true);
                  updateDropdownPosition();
                }}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setDropdownOpen(true);
                }}
                onKeyDown={(e) => void handleSearchKeyDown(e)}
                placeholder={
                  isEs
                    ? "Buscar arma, armadura, bolsa, capa, comida o poción..."
                    : "Search weapon, armor, bag, cape, food, or potion..."
                }
                className="wl-input w-full rounded-lg py-2.5 pr-9 pl-10 text-[14px]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setDropdownOpen(false);
                  }}
                  aria-label={isEs ? "Limpiar búsqueda" : "Clear search"}
                  className="absolute top-3 right-3 text-zinc-400 hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {autocompletePortal}
          </div>

          {recentCrafts.length > 0 && (
            <div className="space-y-2 pt-2">
              <div className="text-[12px] font-medium text-zinc-500">
                {isEs ? "Recientes" : "Recent"}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {recentCrafts.map((item) => {
                  const label = isEs ? item.nameEs : item.nameEn;
                  const iconId = buildEnchantedItemId(
                    item.baseId,
                    item.enchantment,
                  );
                  return (
                    <div
                      key={item.baseId}
                      className="group inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#111113] py-1 pr-1.5 pl-1.5 text-[12.5px] font-medium text-zinc-200 transition-colors hover:border-white/[0.18] hover:bg-[#161619]"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectRecent(item)}
                        className="inline-flex items-center gap-2 pr-1 text-left"
                      >
                        <AlbionItemIcon itemId={iconId} size={22} alt={label} />
                        <span>{label}</span>
                        {item.enchantment > 0 && (
                          <span className="tabular-nums text-[11px] text-zinc-400">
                            .{item.enchantment}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeRecentCraft(item.baseId)}
                        aria-label={
                          isEs ? `Quitar ${label}` : `Remove ${label}`
                        }
                        className="rounded p-0.5 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100 hover:text-zinc-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* User's Own Recent Craft Chips (only populated from items the user opened) */}
      {recentCrafts.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11.5px] font-medium text-zinc-500">
            {isEs ? "Recientes:" : "Recent:"}
          </span>
          {recentCrafts.map((item) => {
            const isActive = item.baseId === selectedBaseId;
            const label = isEs ? item.nameEs : item.nameEn;
            const iconId = buildEnchantedItemId(item.baseId, item.enchantment);
            return (
              <div
                key={item.baseId}
                className={`group inline-flex items-center gap-1 rounded-lg border py-1 pr-1.5 pl-1.5 text-[12px] font-medium transition-colors ${
                  isActive
                    ? "border-white/25 bg-[#161619] text-white"
                    : "border-white/[0.08] bg-[#111113] text-zinc-300 hover:border-white/[0.16] hover:bg-[#161619] hover:text-white"
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleSelectRecent(item)}
                  className="inline-flex items-center gap-1.5 pr-1"
                >
                  <AlbionItemIcon itemId={iconId} size={20} alt={label} />
                  <span>{label}</span>
                </button>
                <button
                  type="button"
                  onClick={() => removeRecentCraft(item.baseId)}
                  aria-label={isEs ? `Quitar ${label}` : `Remove ${label}`}
                  className="rounded p-0.5 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100 hover:text-zinc-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Main Full-Width 2-Column Analytical Workspace */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[400px_minmax(0,1fr)] xl:grid-cols-[440px_minmax(0,1fr)]">
        {/* LEFT COLUMN: Controls */}
        <Panel className="space-y-4 p-5">
          {/* 1. Item Search */}
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-zinc-400">
              {isEs ? "Objeto a craftear" : "Item to craft"}
            </label>
            <div ref={searchBoxRef} className="relative">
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
                  placeholder={
                    isEs
                      ? "Buscar arma, armadura, bolsa, capa, comida..."
                      : "Search weapon, armor, bag, cape, food..."
                  }
                  className="wl-input w-full rounded-lg py-2 pr-8 pl-9 text-[13px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setDropdownOpen(false);
                    }}
                    className="absolute top-2.5 right-2.5 text-zinc-400 hover:text-zinc-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {autocompletePortal}
            </div>
          </div>

          {/* 2. Tier & Enchantment */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-zinc-400">
                Tier
              </label>
              <div className="grid grid-cols-5 gap-1 rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                {TIERS.map((tier) => {
                  const active = activeTier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => void handleTierSwitch(tier)}
                      className={`tabular-nums rounded-md py-1.5 text-[12px] font-semibold transition-colors ${
                        active
                          ? "bg-zinc-100 text-zinc-950"
                          : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                      }`}
                    >
                      T{tier}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center justify-between text-[12px] font-medium text-zinc-400">
                <span>{isEs ? "Encantamiento" : "Enchantment"}</span>
                {!supportsEnchant && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500">
                    <Lock className="h-2.5 w-2.5" />
                    .0
                  </span>
                )}
              </label>
              <div className="grid grid-cols-5 gap-1 rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                {ENCHANTS.map((lvl) => {
                  const active = effectiveEnchantment === lvl;
                  const disabled = lvl > maxEnchant;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        setEnchantment(lvl);
                        setSellPriceOverride(null);
                        setMaterialPriceOverrides({});
                      }}
                      className={`tabular-nums rounded-md py-1.5 text-[12px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
                        active
                          ? "bg-zinc-100 text-zinc-950"
                          : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                      }`}
                    >
                      .{lvl}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 3. Quantity */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium text-zinc-400">
                {isEs ? "Cantidad de crafteos" : "Craft quantity"}
              </label>
              {recipe && recipe.amount_crafted > 1 && (
                <span className="tabular-nums text-[11.5px] text-zinc-400">
                  ×{recipe.amount_crafted} ={" "}
                  <strong className="text-zinc-200">
                    {craftsQty * recipe.amount_crafted}{" "}
                    {isEs ? "uds." : "units"}
                  </strong>
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                {QUICK_QUANTITIES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setCraftsQty(q)}
                    className={`tabular-nums rounded-md px-3 py-1 text-[12px] font-semibold transition-colors ${
                      craftsQty === q
                        ? "bg-zinc-100 text-zinc-950"
                        : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                    }`}
                  >
                    {q}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={1}
                max={9999}
                value={craftsQty}
                onChange={(e) => {
                  const val = Math.max(
                    1,
                    Math.min(9999, Math.trunc(Number(e.target.value) || 1)),
                  );
                  setCraftsQty(val);
                }}
                aria-label={isEs ? "Cantidad personalizada" : "Custom quantity"}
                className="wl-input tabular-nums w-full rounded-lg px-3 py-1.5 text-[13px] font-semibold"
              />
            </div>
          </div>

          {/* 4. Crafting Location (Cities + Black Zone Hideout) + Daily Bonus */}
          <div className="space-y-3 border-t border-white/[0.07] pt-3.5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[12px] font-medium text-zinc-400">
                  {isEs ? "Ubicación de crafteo" : "Crafting location"}
                </label>
                {recipe?.bonus_city && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isHideoutMode && recipeHasHoBiome) {
                        setHoBiome(recipe.bonus_city!);
                      } else {
                        setCraftingCity(recipe.bonus_city!);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      (
                        isHideoutMode
                          ? hoBiomeMatchesRecipe
                          : craftingCity === recipe.bonus_city
                      )
                        ? "border-[#D4B475]/35 bg-[#D4B475]/10 text-[#D4B475]"
                        : "border-white/[0.1] bg-white/[0.04] text-zinc-300 hover:border-[#D4B475]/30 hover:text-[#D4B475]"
                    }`}
                  >
                    <Star className="h-3 w-3" />
                    <span>
                      {recipe.bonus_city} +{recipe.bonus_pct}%
                    </span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {CRAFTING_CITIES.map((city) => {
                  const isSelected = craftingCity === city;
                  const isBonus = recipe?.bonus_city === city;
                  return (
                    <button
                      key={city}
                      type="button"
                      onClick={() => setCraftingCity(city)}
                      className={`flex items-center justify-between gap-1 rounded-lg border px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors ${
                        isSelected
                          ? isBonus
                            ? "border-[#D4B475]/40 bg-[#161619] text-white"
                            : "border-white/25 bg-[#161619] text-white"
                          : isBonus
                            ? "border-white/[0.11] bg-[#0D0D10] text-zinc-200 hover:border-[#D4B475]/35"
                            : "border-white/[0.07] bg-[#0D0D10] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                      }`}
                    >
                      <span className="truncate">{city}</span>
                      {isBonus && (
                        <Star className="h-3 w-3 shrink-0 text-[#D4B475]" />
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCraftingCity(HIDEOUT_LOCATION_ID)}
                  className={`flex items-center justify-between gap-1 rounded-lg border px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors ${
                    isHideoutMode
                      ? hoBiomeMatchesRecipe
                        ? "border-[#D4B475]/40 bg-[#161619] text-white"
                        : "border-white/25 bg-[#161619] text-white"
                      : "border-white/[0.07] bg-[#0D0D10] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                  }`}
                >
                  <span className="truncate">
                    {isEs ? "Escondite (HO)" : "Hideout (HO)"}
                  </span>
                  {isHideoutMode && hoBiomeMatchesRecipe && (
                    <Star className="h-3 w-3 shrink-0 text-[#D4B475]" />
                  )}
                </button>
              </div>
            </div>

            {!isHideoutMode && (
              <label className="flex items-center gap-2 text-[12px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={island}
                  onChange={(e) => setIsland(e.target.checked)}
                />
                {isEs ? "Isla de " : "Island of "}
                {craftingCity}
              </label>
            )}

            {/* Compact Outlands Hideout Controls (Power 1-9, Zone Quality Q1-Q6, Biome) */}
            {isHideoutMode && (
              <div className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#0D0D10] p-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <label
                      htmlFor="ho-biome-select"
                      className="font-medium text-zinc-400"
                    >
                      {isEs ? "Bioma del HO" : "HO biome"}
                    </label>
                    <span
                      className={`tabular-nums text-[11px] font-medium ${
                        hoBiomeMatchesRecipe
                          ? "text-[#D4B475]"
                          : "text-zinc-500"
                      }`}
                    >
                      {hoBiomeMatchesRecipe
                        ? isEs
                          ? "Especialidad activa"
                          : "Specialty match"
                        : isEs
                          ? "Sin especialidad"
                          : "No specialty"}
                    </span>
                  </div>
                  <select
                    id="ho-biome-select"
                    value={hoBiome}
                    onChange={(e) => setHoBiome(e.target.value)}
                    className="wl-input w-full rounded-md px-2.5 py-1.5 text-[12px] font-medium"
                  >
                    {HO_BIOMES.map((biome) => (
                      <option key={biome.city} value={biome.city}>
                        {isEs ? biome.labelEs : biome.labelEn}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-medium text-zinc-400">
                      {isEs ? "Nivel de energía" : "Power level"}
                    </span>
                    <span className="tabular-nums text-[11px] text-zinc-300">
                      +{formatBonusPct(hoGeneralistPct)}%
                      {hoSpecialistPowerPct > 0 && (
                        <span className="text-[#D4B475]">
                          {" "}
                          · +{formatBonusPct(hoSpecialistPowerPct)}%
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-9 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5">
                    {HO_POWER_LEVELS.map((lv) => (
                      <button
                        key={lv}
                        type="button"
                        onClick={() => setHoPowerLevel(lv)}
                        className={`tabular-nums rounded py-1 text-[11.5px] font-semibold transition-colors ${
                          hoPowerLevel === lv
                            ? "bg-zinc-100 text-zinc-950"
                            : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                        }`}
                      >
                        {lv}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-medium text-zinc-400">
                      {isEs ? "Calidad de zona" : "Zone quality"}
                    </span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        hoQualityPct > 0 ? "text-[#D4B475]" : "text-zinc-500"
                      }`}
                    >
                      +{hoQualityPct}%
                    </span>
                  </div>
                  <div className="grid grid-cols-6 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5">
                    {HO_ZONE_QUALITIES.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setHoZoneQuality(q)}
                        className={`tabular-nums rounded py-1 text-[11.5px] font-semibold transition-colors ${
                          hoZoneQuality === q
                            ? "bg-zinc-100 text-zinc-950"
                            : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                        }`}
                      >
                        Q{q}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Daily Production Bonus (0%, +10%, +20% presets + optional custom 0–50% input) */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="text-[12px] font-medium text-zinc-400">
                {isEs ? "Bono diario" : "Daily bonus"}
              </span>
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center gap-1 overflow-hidden rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                  {DAILY_BONUS_OPTIONS.map((pct) => {
                    const active =
                      customDailyBonusStr === "" && dailyBonusPct === pct;
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => {
                          setDailyBonusPct(pct);
                          setCustomDailyBonusStr("");
                        }}
                        className={`tabular-nums rounded-md border-0 px-2.5 py-1 text-[11.5px] font-semibold outline-none transition-colors ${
                          active
                            ? "bg-zinc-100 text-zinc-950"
                            : "bg-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                        }`}
                      >
                        {pct === 0 ? "0%" : `+${pct}%`}
                      </button>
                    );
                  })}
                </div>
                <div className="relative w-[68px]">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={50}
                    step={1}
                    value={customDailyBonusStr}
                    placeholder="0–50"
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw.trim() === "") {
                        setCustomDailyBonusStr("");
                        setDailyBonusPct(0);
                        return;
                      }
                      const parsed = Number(raw);
                      if (!Number.isFinite(parsed)) return;
                      const clamped = Math.min(
                        50,
                        Math.max(0, Math.round(parsed)),
                      );
                      setCustomDailyBonusStr(String(clamped));
                      setDailyBonusPct(clamped);
                    }}
                    onBlur={() => {
                      if (customDailyBonusStr.trim() === "") return;
                      const parsed = Math.min(
                        50,
                        Math.max(
                          0,
                          Math.round(Number(customDailyBonusStr) || 0),
                        ),
                      );
                      setDailyBonusPct(parsed);
                      if (parsed === 0 || parsed === 10 || parsed === 20) {
                        setCustomDailyBonusStr("");
                      } else {
                        setCustomDailyBonusStr(String(parsed));
                      }
                    }}
                    aria-label={
                      isEs
                        ? "Bono diario personalizado (%)"
                        : "Custom daily bonus (%)"
                    }
                    title={
                      isEs
                        ? "Bono personalizado de evento (0–50%)"
                        : "Custom event bonus (0–50%)"
                    }
                    className={`wl-input no-spinners tabular-nums w-full rounded-lg py-1.5 pr-5 pl-2 text-right text-[11.5px] font-semibold ${
                      customDailyBonusStr !== ""
                        ? "!border-white/30 text-white"
                        : ""
                    }`}
                  />
                  <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px] text-zinc-500">
                    %
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 5. Focus, Spec Focus Cost & Editable Return Rate (RRR %) */}
          <div className="space-y-3 border-t border-white/[0.07] pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={useFocus}
                onClick={() => setUseFocus((v) => !v)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${
                  useFocus
                    ? "border-white/25 bg-zinc-100 text-zinc-950"
                    : "border-white/[0.09] bg-[#0D0D10] text-zinc-300 hover:border-white/[0.18]"
                }`}
              >
                <Flame
                  className={`h-3.5 w-3.5 ${useFocus ? "text-zinc-900" : "text-zinc-500"}`}
                />
                <span>{isEs ? "Usar Foco" : "Use Focus"}</span>
                <span className="tabular-nums text-[11px] opacity-80">
                  +59%
                </span>
              </button>

              {useFocus && hasReturnableMaterials && (
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="focus-per-item-input"
                    className="text-[11.5px] font-medium text-zinc-400"
                  >
                    {isEs ? "Foco / crafteo" : "Focus / craft"}
                  </label>
                  <input
                    id="focus-per-item-input"
                    type="number"
                    min={0}
                    max={50000}
                    value={
                      focusOverrideStr !== null
                        ? focusOverrideStr
                        : String(defaultFocusEstimate)
                    }
                    onChange={(e) => {
                      const next = e.target.value;
                      setFocusOverrideStr(next === "" ? null : next);
                    }}
                    className="wl-input tabular-nums w-20 rounded-md px-2 py-1 text-right text-[12px] font-semibold"
                  />
                  {focusOverrideStr !== null && (
                    <button
                      type="button"
                      onClick={() => setFocusOverrideStr(null)}
                      title={isEs ? "Restablecer estimación" : "Reset estimate"}
                      className="text-[11px] text-zinc-400 hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {useFocus && hasReturnableMaterials && (
              <label className="flex items-center justify-between gap-2 text-[12px] text-zinc-400">
                {isEs
                  ? "Eficiencia de foco total (FCE)"
                  : "Total focus cost efficiency (FCE)"}
                <input
                  type="number"
                  min={0}
                  value={totalFce}
                  onChange={(e) => {
                    setTotalFce(
                      Math.max(
                        0,
                        Math.min(1_000_000, Math.trunc(Number(e.target.value))),
                      ),
                    );
                    setFocusOverrideStr(null);
                  }}
                  className="wl-input w-24 rounded-md px-2 py-1 text-right tabular-nums"
                />
              </label>
            )}

            {recipe && !hasReturnableMaterials && (
              <div className="flex items-start gap-2 rounded-lg border border-white/[0.08] bg-[#0D0D10] px-3 py-2 text-[11.5px] leading-snug text-zinc-400">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span>
                  {isEs
                    ? "El foco no devuelve materiales en recetas reales o de mejora."
                    : "Focus does not return materials on Royal or upgrade recipes."}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-zinc-400">
                    {isEs ? "Tasa de retorno (RRR %)" : "Return rate (RRR %)"}
                  </span>
                  {hasReturnableMaterials && rrrOverrideStr !== null && (
                    <button
                      type="button"
                      onClick={() => setRrrOverrideStr(null)}
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      <span>Auto</span>
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={!hasReturnableMaterials}
                    value={
                      !hasReturnableMaterials
                        ? "0.00"
                        : rrrOverrideStr !== null
                          ? rrrOverrideStr
                          : profitReport
                            ? profitReport.effective_rrr_pct.toFixed(2)
                            : "15.25"
                    }
                    onChange={(e) => {
                      const next = e.target.value;
                      setRrrOverrideStr(next.trim() === "" ? null : next);
                    }}
                    aria-label={
                      isEs ? "Tasa de retorno (RRR %)" : "Return rate (RRR %)"
                    }
                    className={`wl-input tabular-nums w-full rounded-lg py-1.5 pr-7 pl-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                      rrrOverrideStr !== null
                        ? "border-white/30 text-white"
                        : ""
                    }`}
                  />
                  <span className="pointer-events-none absolute top-2 right-2.5 text-[12px] text-zinc-500">
                    %
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[12px] font-medium text-zinc-400">
                  {isEs ? "Tasa estación /100 nut." : "Station fee /100 nut."}
                </label>
                <input
                  type="number"
                  min={0}
                  max={9999}
                  value={stationFeePer100}
                  onChange={(e) =>
                    setStationFeePer100(
                      Math.max(0, Math.min(9999, Number(e.target.value) || 0)),
                    )
                  }
                  className="wl-input tabular-nums w-full rounded-lg px-3 py-1.5 text-[13px] font-semibold"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3 border-t border-white/[0.07] pt-3.5 text-[12px] text-zinc-400">
            <label className="flex items-center justify-between gap-3">
              {isEs ? "Diario de trabajador" : "Laborer journal"}
              <select
                value={journalTier}
                onChange={(e) => {
                  setJournalTier(Number(e.target.value));
                  setEmptyPrice(0);
                  setFilledPrice(0);
                }}
                className="wl-input rounded-md px-3 py-1.5 tabular-nums"
              >
                <option value={0}>{isEs ? "Sin diario" : "No journal"}</option>
                {TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    T{tier}
                  </option>
                ))}
              </select>
            </label>
            {journalTier > 0 && (
              <>
                <label className="flex items-center justify-between gap-3">
                  {isEs
                    ? "Fama para el diario por crafteo"
                    : "Journal fame per craft"}
                  <input
                    type="number"
                    value={journalFame}
                    min={0}
                    onChange={(e) =>
                      setJournalFame(
                        Math.max(
                          0,
                          Math.min(
                            1_000_000_000,
                            Math.trunc(Number(e.target.value)),
                          ),
                        ),
                      )
                    }
                    className="wl-input w-28 rounded-md px-2 py-1.5 tabular-nums"
                  />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label>
                    {isEs ? "Precio vacío" : "Empty price"}
                    <SilverInput
                      language={language}
                      value={emptyPrice}
                      onChange={setEmptyPrice}
                      className="wl-input mt-1 w-full rounded-md px-2 py-1.5 tabular-nums"
                    />
                  </label>
                  <label>
                    {isEs ? "Precio lleno" : "Filled price"}
                    <SilverInput
                      language={language}
                      value={filledPrice}
                      onChange={setFilledPrice}
                      className="wl-input mt-1 w-full rounded-md px-2 py-1.5 tabular-nums"
                    />
                  </label>
                </div>
              </>
            )}
          </div>

          {/* 6. Sell City & Market Tax */}
          <div className="space-y-3 border-t border-white/[0.07] pt-3.5">
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-zinc-400">
                {isEs ? "Ciudad de venta" : "Sell city"}
              </label>
              <select
                value={sellCity}
                onChange={(e) => {
                  setSellCity(e.target.value);
                  setSellPriceOverride(null);
                }}
                className="wl-input w-full rounded-lg px-3 py-2 text-[13px] font-medium"
              >
                {SELL_CITIES.map((city) => (
                  <option key={city} value={city}>
                    {city}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex rounded-lg border border-white/[0.08] bg-[#09090B] p-0.5">
                <button
                  type="button"
                  onClick={() => setPremiumTax(true)}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                    premiumTax
                      ? "bg-zinc-100 text-zinc-950"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  Premium 4%
                </button>
                <button
                  type="button"
                  onClick={() => setPremiumTax(false)}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                    !premiumTax
                      ? "bg-zinc-100 text-zinc-950"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {isEs ? "Sin Premium 8%" : "No Premium 8%"}
                </button>
              </div>

              <select
                aria-label={isEs ? "Tipo de venta" : "Sale type"}
                value={includeSetupFee ? "order" : "instant"}
                onChange={(e) => {
                  setIncludeSetupFee(e.target.value === "order");
                  setSellPriceOverride(null);
                }}
                className="wl-input rounded-md px-2 py-1.5 text-[12px] tabular-nums"
              >
                <option value="order">
                  {isEs ? "Orden de venta +2,5%" : "Sell order +2.5%"}
                </option>
                <option value="instant">
                  {isEs ? "Venta instantánea" : "Instant sale"}
                </option>
              </select>
            </div>
          </div>
        </Panel>

        {/* RIGHT COLUMN: Live Breakdown */}
        <div className="min-w-0 space-y-5">
          {/* Selected Item Header + Single-Batch Live Price Refresh */}
          <Panel className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-4 p-4 sm:px-5">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                  <AlbionItemIcon
                    itemId={targetItemId}
                    size={48}
                    alt={displayTitle}
                    className="!rounded-md !border-0 !bg-transparent"
                  />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display truncate text-[17.5px] font-bold tracking-tight text-zinc-50">
                    {displayTitle}
                  </h3>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                    {activeTier > 0 && (
                      <span className="tabular-nums rounded border border-white/[0.12] bg-[#161619] px-1.5 py-0.5 font-semibold text-zinc-200">
                        T{activeTier}
                        {supportsEnchant && effectiveEnchantment > 0
                          ? `.${effectiveEnchantment}`
                          : ""}
                      </span>
                    )}
                    {recipe && (
                      <span className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-zinc-300">
                        {recipe.category}
                      </span>
                    )}
                    {recipe && recipe.amount_crafted > 1 && (
                      <span className="tabular-nums rounded border border-white/[0.12] bg-[#161619] px-1.5 py-0.5 font-semibold text-zinc-200">
                        ×{recipe.amount_crafted} / craft
                      </span>
                    )}
                    <span className="text-zinc-500">·</span>
                    <span className="text-zinc-400">
                      {serverLabel(server, language)}
                    </span>
                    {lastUpdatedLabel && (
                      <>
                        <span className="text-zinc-600">·</span>
                        <span className="tabular-nums text-zinc-400">
                          {lastUpdatedLabel}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {cooldownRemaining > 0 && (
                  <span className="tabular-nums inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#161619] px-2.5 py-1.5 text-[12px] text-zinc-300">
                    <Clock className="h-3.5 w-3.5 text-zinc-400" />
                    <span>{cooldownRemaining}s</span>
                  </span>
                )}
                <button
                  type="button"
                  disabled={!recipe || fetchingPrices}
                  onClick={() => {
                    if (recipe) void fetchBatchedPrices(recipe, server, true);
                  }}
                  className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12.5px]"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${fetchingPrices ? "animate-spin" : ""}`}
                  />
                  <span>{isEs ? "Actualizar precios" : "Refresh prices"}</span>
                </button>
              </div>
            </div>
          </Panel>

          {recipeLoading ? (
            <Panel className="flex items-center justify-center gap-2.5 py-14 text-[13px] text-zinc-400">
              <RefreshCw className="h-4 w-4 animate-spin text-zinc-400" />
              <span>
                {isEs
                  ? "Cargando receta oficial..."
                  : "Loading official recipe..."}
              </span>
            </Panel>
          ) : recipe && !profitReport ? (
            <Panel className="p-5 text-[13px] text-zinc-400">
              {calculationFailed
                ? isEs
                  ? "No se pudo calcular la ganancia."
                  : "Could not calculate profit."
                : isEs
                  ? "Calculando…"
                  : "Calculating…"}
            </Panel>
          ) : !recipe || !profitReport ? (
            <Panel className="space-y-3 p-6">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#D4B475]" />
                <div className="space-y-1">
                  <div className="text-[14.5px] font-semibold text-zinc-100">
                    {isEs
                      ? "Este objeto no tiene receta de crafteo verificada"
                      : "This item has no verified crafting recipe"}
                  </div>
                  <p className="text-[13px] leading-relaxed text-zinc-400">
                    {isEs
                      ? "Este objeto puede no ser crafteable (recurso bruto, montura especial o reliquia) o requerir sincronizar el catálogo completo de recetas."
                      : "This item may not be craftable (raw resource, special mount, or relic) or may require syncing the full recipe catalog."}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-8">
                <button
                  type="button"
                  disabled={syncingRecipes}
                  onClick={() => void handleSyncFullRecipes()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                >
                  <Sparkles
                    className={`h-3.5 w-3.5 text-zinc-400 ${syncingRecipes ? "animate-spin" : ""}`}
                  />
                  <span>
                    {isEs
                      ? "Sincronizar catálogo completo de recetas"
                      : "Sync full official recipe catalog"}
                  </span>
                </button>
              </div>
            </Panel>
          ) : (
            <>
              {/* TOP VERDICT CARD: Prominent Animated Rentabilidad Neta (ABOVE Materiales necesarios) */}
              <Panel
                className={`overflow-hidden transition-colors duration-200 ${
                  missingSellPrice
                    ? fetchingPrices
                      ? "border-white/[0.08]"
                      : "!border-[#D4B475]/25"
                    : isProfitable
                      ? "!border-[#52B788]/20"
                      : "!border-[#D9535F]/25"
                }`}
              >
                {/* Verdict Header + Editable Sell Unit Price */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3">
                  <div className="flex items-center gap-2">
                    <h4 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                      {isEs ? "Rentabilidad neta" : "Net profitability"}
                    </h4>
                    <span className="tabular-nums rounded border border-white/[0.08] bg-[#161619] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                      {recipe.amount_crafted > 1
                        ? `${profitReport.crafts} × ${recipe.amount_crafted} = ${profitReport.total_output_units} ${isEs ? "uds." : "units"}`
                        : `${profitReport.total_output_units} ${
                            isEs
                              ? profitReport.total_output_units === 1
                                ? "ud."
                                : "uds."
                              : profitReport.total_output_units === 1
                                ? "unit"
                                : "units"
                          }`}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[12px]">
                    <span className="text-zinc-400">
                      {isEs
                        ? `Venta en ${sellCity} (c/u):`
                        : `Sell in ${sellCity} (ea):`}
                    </span>
                    <SilverInput
                      value={effectiveSellUnitPrice}
                      onChange={(next) => setSellPriceOverride(next)}
                      language={language}
                      ariaLabel={
                        isEs ? "Precio de venta unitario" : "Unit sell price"
                      }
                      className={`wl-input tabular-nums w-32 rounded-md px-2.5 py-1 text-right text-[12.5px] font-bold ${
                        sellPriceOverride !== null
                          ? "border-white/30 text-white"
                          : effectiveSellUnitPrice <= 0
                            ? "border-[#D4B475]/40 bg-[#D4B475]/[0.07] text-[#D4B475]"
                            : "text-[#D4B475]"
                      }`}
                    />
                  </div>
                </div>

                {/* Headline Profit / Loss + ROI Band (or Calm Neutral/Amber State when Sell Price is 0) */}
                {missingSellPrice ? (
                  <div
                    className={`grid grid-cols-1 divide-y divide-white/[0.08] transition-colors duration-200 sm:grid-cols-12 sm:divide-x sm:divide-y-0 ${
                      fetchingPrices ? "bg-[#0D0D10]" : "bg-[#D4B475]/[0.05]"
                    }`}
                  >
                    <div className="space-y-2 px-5 py-5 sm:col-span-8">
                      {fetchingPrices ? (
                        <div className="flex items-center gap-2.5 text-[14px] font-medium text-zinc-300">
                          <RefreshCw className="h-4 w-4 animate-spin text-zinc-400" />
                          <span>
                            {isEs
                              ? `Consultando precios en ${sellCity}...`
                              : `Fetching prices in ${sellCity}...`}
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="h-4 w-4 shrink-0 text-[#D4B475]" />
                            <span className="font-display text-[22px] font-bold leading-tight tracking-tight text-[#D4B475] sm:text-[24px]">
                              {isEs ? "Sin precio de venta" : "No sell price"}
                            </span>
                          </div>
                          <p className="text-[12.5px] leading-relaxed text-zinc-300">
                            {isEs
                              ? `No hay cotización registrada en ${sellCity}. Ingresa un precio manual arriba o cambia de ciudad de venta para calcular la ganancia.`
                              : `No quote recorded in ${sellCity}. Enter a manual sell price above or switch sell city to calculate profit.`}
                          </p>
                          {alternativeSellCityValid &&
                            autoSellInfo.alternativeCity && (
                              <div className="pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSellCity(autoSellInfo.alternativeCity!);
                                    setSellPriceOverride(null);
                                  }}
                                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                                >
                                  <span>
                                    {isEs
                                      ? `Cambiar a ${autoSellInfo.alternativeCity}`
                                      : `Switch to ${autoSellInfo.alternativeCity}`}
                                  </span>
                                  <span className="tabular-nums font-semibold text-[#D4B475]">
                                    (
                                    {formatSilver(
                                      autoSellInfo.alternativePrice,
                                      language,
                                    )}{" "}
                                    {isEs ? "plata" : "silver"})
                                  </span>
                                </button>
                              </div>
                            )}
                        </>
                      )}
                    </div>

                    <div className="flex flex-col justify-center px-5 py-5 sm:col-span-4">
                      <div className="text-[12px] font-semibold tracking-tight text-zinc-400">
                        ROI %
                      </div>
                      <div className="font-display tabular-nums mt-1.5 text-[30px] font-bold leading-none tracking-tight text-zinc-500">
                        —
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`grid grid-cols-1 divide-y divide-white/[0.08] transition-colors duration-200 sm:grid-cols-12 sm:divide-x sm:divide-y-0 ${
                      isProfitable
                        ? "bg-[#52B788]/[0.05]"
                        : "bg-[#D9535F]/[0.06]"
                    }`}
                  >
                    <div className="px-5 py-5 sm:col-span-7">
                      <div className="text-[12px] font-semibold tracking-tight text-zinc-400">
                        {isProfitable
                          ? isEs
                            ? "Ganancia neta"
                            : "Net profit"
                          : isEs
                            ? "Pérdida neta"
                            : "Net loss"}
                      </div>
                      <div
                        className={`font-display tabular-nums mt-1.5 text-[34px] font-bold leading-none tracking-tight sm:text-[38px] ${
                          isProfitable ? "text-[#52B788]" : "text-[#D9535F]"
                        }`}
                      >
                        {Math.round(animatedNetProfit) > 0 ? "+" : ""}
                        {formatSilver(Math.round(animatedNetProfit), language)}
                        <span className="ml-2 font-sans text-[13px] font-medium text-zinc-400">
                          {isEs ? "plata" : "silver"}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col justify-center px-5 py-5 sm:col-span-5">
                      <div className="text-[12px] font-semibold tracking-tight text-zinc-400">
                        ROI %
                      </div>
                      <div
                        className={`font-display tabular-nums mt-1.5 text-[32px] font-bold leading-none tracking-tight sm:text-[36px] ${
                          isProfitable ? "text-[#52B788]" : "text-[#D9535F]"
                        }`}
                      >
                        {animatedRoiPct > 0.05 ? "+" : ""}
                        {animatedRoiPct.toFixed(1)}%
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap justify-between gap-2 border-t border-white/[0.08] px-5 py-3 text-[12px] text-zinc-300 tabular-nums">
                  <span>
                    {isEs
                      ? "Precio de equilibrio por unidad"
                      : "Break-even unit price"}{" "}
                    ·{" "}
                    {formatSilver(profitReport.break_even_sell_price, language)}
                  </span>
                  {profitReport.journal_fame_threshold > 0 && (
                    <span>
                      {isEs ? "Diarios llenos" : "Filled journals"} ·{" "}
                      {profitReport.journal_yield}
                      {" · "}
                      {profitReport.journal_remaining_fame}/
                      {profitReport.journal_fame_threshold}{" "}
                      {isEs ? "fama" : "fame"}
                      {" · "}
                      {profitReport.journal_profit > 0 ? "+" : ""}
                      {formatSilver(profitReport.journal_profit, language)}{" "}
                      {isEs ? "plata" : "silver"}
                    </span>
                  )}
                </div>

                {/* Clickable Sell-City Quick Comparison Strip */}
                {(sellCityComparisons.length >= 2 ||
                  (missingSellPrice && sellCityComparisons.length >= 1)) && (
                  <div className="border-t border-white/[0.08] bg-[#0D0D10] px-5 py-2.5">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-500">
                      <span>
                        {isEs
                          ? "Comparar venta por ciudad"
                          : "Compare sell cities"}
                      </span>
                      {bestSellComparisonCity && (
                        <span className="inline-flex items-center gap-1 text-[#D4B475]">
                          <Star className="h-2.5 w-2.5" />
                          <span>
                            {isEs
                              ? `Mejor: ${bestSellComparisonCity}`
                              : `Best: ${bestSellComparisonCity}`}
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {sellCityComparisons.map((entry) => {
                        const isSelected = sellCity === entry.city;
                        const isBest = entry.city === bestSellComparisonCity;
                        const positive = entry.netProfit >= 0;
                        return (
                          <button
                            key={entry.city}
                            type="button"
                            onClick={() => {
                              setSellCity(entry.city);
                              setSellPriceOverride(null);
                            }}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] transition-colors ${
                              isSelected
                                ? "border-white/25 bg-[#161619] text-white"
                                : isBest
                                  ? "border-[#D4B475]/30 bg-[#111113] text-zinc-200 hover:border-[#D4B475]/50 hover:bg-[#161619]"
                                  : "border-white/[0.07] bg-[#111113] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-100"
                            }`}
                          >
                            {isBest && (
                              <Star className="h-2.5 w-2.5 shrink-0 text-[#D4B475]" />
                            )}
                            <span className="font-medium">{entry.city}</span>
                            <span
                              className={`tabular-nums font-semibold ${
                                positive ? "text-[#52B788]" : "text-[#D9535F]"
                              }`}
                            >
                              {entry.netProfit > 0 ? "+" : ""}
                              {formatCompactSilver(entry.netProfit, language)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Missing Material Price Guard Banner */}
                {!fetchingPrices && missingPriceMaterials.length > 0 && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 border-t border-[#D4B475]/25 bg-[#D4B475]/[0.07] px-5 py-2.5 text-[12.5px] text-zinc-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D4B475]" />
                    <div className="min-w-0 leading-snug">
                      <span className="font-semibold text-[#D4B475]">
                        {isEs
                          ? `Falta precio en ${missingPriceMaterials.length} material${missingPriceMaterials.length === 1 ? "" : "es"} — la ganancia real puede ser menor`
                          : `Missing price on ${missingPriceMaterials.length} material${missingPriceMaterials.length === 1 ? "" : "s"} — actual profit may be lower`}
                      </span>
                      <span className="ml-1.5 text-zinc-400">
                        (
                        {missingPriceMaterials
                          .map((m) => (isEs ? m.name_es : m.name_en))
                          .join(", ")}
                        )
                      </span>
                    </div>
                  </div>
                )}

                {/* Paired Supporting Metrics Strip: Coste total | Venta esperada | Por unidad | Plata / foco */}
                <div className="grid grid-cols-2 divide-y divide-white/[0.07] border-t border-white/[0.08] bg-[#111113] lg:grid-cols-4 lg:divide-x lg:divide-y-0">
                  <div className="px-4 py-3.5">
                    <div className="text-[11.5px] font-medium text-zinc-400">
                      {isEs ? "Coste total" : "Total cost"}
                    </div>
                    <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-zinc-100">
                      {formatSilver(Math.round(animatedTotalCost), language)}
                    </div>
                    <div className="tabular-nums mt-0.5 text-[11px] text-zinc-500">
                      {formatSilver(
                        Math.round(
                          profitReport.total_cost_silver /
                            profitReport.total_output_units,
                        ),
                        language,
                      )}{" "}
                      /{isEs ? "ud." : "unit"}
                    </div>
                  </div>

                  <div className="px-4 py-3.5">
                    <div className="text-[11.5px] font-medium text-zinc-400">
                      {isEs
                        ? "Venta esperada (tras imp.)"
                        : "Expected sell (after tax)"}
                    </div>
                    {missingSellPrice ? (
                      <>
                        <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-zinc-500">
                          —
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                          {isEs
                            ? `Sin precio en ${sellCity}`
                            : `No price in ${sellCity}`}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-[#D4B475]">
                          {formatSilver(
                            Math.round(animatedNetRevenue),
                            language,
                          )}
                        </div>
                        <div className="tabular-nums mt-0.5 truncate text-[11px] text-zinc-500">
                          −
                          {formatSilver(
                            profitReport.tax_and_setup_silver,
                            language,
                          )}{" "}
                          (
                          {(
                            profitReport.market_tax_pct +
                            profitReport.setup_fee_pct
                          ).toFixed(1)}
                          %)
                        </div>
                      </>
                    )}
                  </div>

                  <div className="px-4 py-3.5">
                    <div className="text-[11.5px] font-medium text-zinc-400">
                      {isEs ? "Por unidad" : "Per unit"}
                    </div>
                    {missingSellPrice ? (
                      <>
                        <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-zinc-500">
                          —
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">
                          {isEs ? "Sin precio de venta" : "No sell price"}
                        </div>
                      </>
                    ) : (
                      <>
                        <div
                          className={`font-display tabular-nums mt-1 text-[17px] font-bold leading-tight ${
                            isProfitable ? "text-[#52B788]" : "text-[#D9535F]"
                          }`}
                        >
                          {Math.round(animatedProfitPerUnit) > 0 ? "+" : ""}
                          {formatSilver(
                            Math.round(animatedProfitPerUnit),
                            language,
                          )}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[11px] text-zinc-500">
                          {isEs ? "neto por unidad" : "net per unit"}
                        </div>
                      </>
                    )}
                  </div>

                  <div className="px-4 py-3.5">
                    <div className="text-[11.5px] font-medium text-zinc-400">
                      {isEs ? "Plata por punto de foco" : "Silver per focus"}
                    </div>
                    {!profitReport.has_returnable_materials ? (
                      <>
                        <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-zinc-500">
                          —
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">
                          {isEs ? "Sin retorno" : "No return"}
                        </div>
                      </>
                    ) : missingSellPrice ? (
                      <>
                        <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-zinc-500">
                          —
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">
                          {useFocus
                            ? isEs
                              ? "Sin precio de venta"
                              : "No sell price"
                            : isEs
                              ? "Activa Foco"
                              : "Enable Focus"}
                        </div>
                      </>
                    ) : profitReport.silver_per_focus !== null ? (
                      <>
                        <div
                          className={`font-display tabular-nums mt-1 text-[17px] font-bold leading-tight ${
                            profitReport.silver_per_focus >= 0
                              ? "text-[#D4B475]"
                              : "text-[#D9535F]"
                          }`}
                        >
                          {Math.round(animatedSilverPerFocus) > 0 ? "+" : ""}
                          {formatSilver(
                            Math.round(animatedSilverPerFocus),
                            language,
                          )}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[11px] text-zinc-500">
                          {formatSilver(
                            profitReport.total_focus_used,
                            language,
                          )}{" "}
                          {isEs ? "foco total" : "total focus"}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="font-display tabular-nums mt-1 text-[17px] font-bold leading-tight text-zinc-600">
                          —
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">
                          {isEs ? "Activa Foco" : "Enable Focus"}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </Panel>

              {/* MATERIALS TABLE: Directly beneath the top verdict strip */}
              <Panel className="overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <Hammer className="h-4 w-4 text-zinc-400" />
                    <h4 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                      {isEs ? "Materiales necesarios" : "Required materials"}
                    </h4>
                  </div>
                  <span className="tabular-nums text-[12px] text-zinc-400">
                    RRR{" "}
                    <strong className="font-semibold text-zinc-100">
                      {profitReport.has_returnable_materials
                        ? `${profitReport.effective_rrr_pct.toFixed(2)}%`
                        : "0%"}
                    </strong>
                    {profitReport.has_returnable_materials &&
                      profitReport.city_bonus_active && (
                        <span className="ml-1.5 text-[#D4B475]">
                          ·{" "}
                          {isHideoutMode
                            ? `${isEs ? "Escondite" : "Hideout"} Lv ${hoPowerLevel} Q${hoZoneQuality}`
                            : `${craftingCity} +${recipe.bonus_pct}%`}
                        </span>
                      )}
                  </span>
                </div>

                <div className="overflow-x-auto px-5 py-2.5">
                  <table className="w-full text-left text-[12.5px]">
                    <thead>
                      <tr className="border-b border-white/[0.08] text-[11.5px] font-medium text-zinc-400">
                        <th className="py-2 pr-3">
                          {isEs ? "Material" : "Material"}
                        </th>
                        <th className="px-2 py-2 text-right">
                          {isEs ? "Base" : "Raw"}
                        </th>
                        <th className="px-2 py-2 text-right">
                          {isEs ? "Efectiva" : "Effective"}
                        </th>
                        <th className="px-2 py-2 text-right">
                          {isEs ? "Precio unit." : "Unit price"}
                        </th>
                        <th className="py-2 pl-3 text-right">
                          {isEs ? "Subtotal" : "Subtotal"}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {recipe.materials.map((mat, idx) => {
                        const row = profitReport.materials[idx];
                        const matName = isEs ? mat.name_es : mat.name_en;
                        const cityHint =
                          resolvedMaterialsPricing.hints[mat.item_id];
                        const isOverridden =
                          materialPriceOverrides[mat.item_id] !== undefined;
                        const isMissingPrice =
                          !fetchingPrices && row.unit_price_silver <= 0;

                        return (
                          <tr
                            key={mat.item_id}
                            className={`transition-colors ${
                              isMissingPrice
                                ? "bg-[#D4B475]/[0.04] hover:bg-[#D4B475]/[0.07]"
                                : "hover:bg-white/[0.025]"
                            }`}
                          >
                            <td className="py-2.5 pr-3">
                              <div className="flex items-center gap-2.5">
                                <AlbionItemIcon
                                  itemId={mat.item_id}
                                  size={34}
                                  alt={matName}
                                />
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-zinc-100">
                                    {matName}
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                                    {!mat.returnable ? (
                                      <span className="rounded border border-white/[0.12] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                                        {isEs ? "Sin retorno" : "No return"}
                                      </span>
                                    ) : (
                                      <span>
                                        ×{mat.quantity}/
                                        {isEs ? "craft" : "craft"}
                                      </span>
                                    )}
                                    {isMissingPrice && (
                                      <span className="rounded border border-[#D4B475]/35 bg-[#D4B475]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#D4B475]">
                                        {isEs
                                          ? "Falta precio"
                                          : "Missing price"}
                                      </span>
                                    )}
                                    {cityHint && (
                                      <span className="truncate text-zinc-500">
                                        · {cityHint}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="tabular-nums px-2 py-2.5 text-right text-zinc-300">
                              {formatSilver(row.raw_total_qty, language)}
                            </td>

                            <td className="tabular-nums px-2 py-2.5 text-right font-medium text-zinc-100">
                              {mat.returnable
                                ? row.effective_qty.toFixed(1)
                                : formatSilver(row.raw_total_qty, language)}
                            </td>

                            <td className="px-2 py-2.5 text-right">
                              <SilverInput
                                value={
                                  resolvedMaterialsPricing.prices[
                                    mat.item_id
                                  ] ?? 0
                                }
                                onChange={(next) => {
                                  setMaterialPriceOverrides((prev) => ({
                                    ...prev,
                                    [mat.item_id]: next,
                                  }));
                                }}
                                language={language}
                                ariaLabel={`${isEs ? "Precio de" : "Price for"} ${matName}`}
                                className={`wl-input tabular-nums w-28 rounded-md px-2 py-1 text-right text-[12.5px] font-semibold ${
                                  isMissingPrice
                                    ? "!border-[#D4B475]/45 !bg-[#D4B475]/[0.08] text-[#D4B475]"
                                    : isOverridden
                                      ? "border-white/30 text-white"
                                      : "text-[#D4B475]"
                                }`}
                              />
                            </td>

                            <td className="tabular-nums py-2.5 pl-3 text-right font-semibold text-zinc-100">
                              {formatSilver(row.subtotal_silver, language)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Station & Item Value Footnote */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] bg-[#0D0D10] px-5 py-2.5 text-[12px] text-zinc-400">
                  {recipe.item_value > 0 && (
                    <span className="tabular-nums inline-flex items-center gap-1.5">
                      <Info className="h-3.5 w-3.5 text-zinc-500" />
                      <span>
                        {isEs ? "Valor base:" : "Item value:"}{" "}
                        <strong className="text-zinc-200">
                          {formatSilver(recipe.item_value, language)}
                        </strong>{" "}
                        · {isEs ? "Tasa estación:" : "Station fee:"}{" "}
                        <strong className="text-zinc-200">
                          {formatSilver(
                            profitReport.station_fee_silver,
                            language,
                          )}
                        </strong>
                      </span>
                    </span>
                  )}
                  <span className="tabular-nums ml-auto">
                    {isEs ? "Materiales:" : "Materials:"}{" "}
                    <strong className="text-zinc-100">
                      {formatSilver(
                        profitReport.materials_cost_silver,
                        language,
                      )}
                    </strong>
                  </span>
                </div>
              </Panel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
