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
import { PageHeader, Panel, SubTabBar } from "../components/ui";
import {
  buildEnchantedItemId,
  isRawAlbionItemId,
  itemSupportsEnchantment,
  itemSupportsQuality,
  parseEnchantmentFromItemId,
  parseItemTier,
  replaceItemTier,
  stripEnchantmentFromItemId,
} from "../lib/albionItems";
import {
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
  CatalogItem,
  CatalogStatus,
  Language,
  MarketHistoryResponse,
  MarketQueryResponse,
} from "../types/pandora";

interface MarketViewProps {
  language: Language;
  server: AlbionServer;
  onNotify: (msg: string) => void;
}

type MarketSubTab = "prices" | "crafting";

interface FocusedItemRef {
  baseId: string;
  nameEn: string;
  nameEs: string;
  supportsQuality: boolean;
  supportsEnchantment: boolean;
}

interface PinnedItem {
  itemId: string;
  baseId: string;
  enchantment: number;
  nameEn: string;
  nameEs: string;
  supportsQuality: boolean;
  supportsEnchantment: boolean;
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

interface ExplorerTile {
  baseId: string;
  shortEs: string;
  shortEn: string;
  fullEs: string;
  fullEn: string;
  tierFlexible?: boolean;
}

interface ExplorerCategory {
  id: string;
  titleEs: string;
  titleEn: string;
  items: readonly ExplorerTile[];
}

const TIERS = [4, 5, 6, 7, 8] as const;
const QUALITIES = [0, 1, 2, 3, 4, 5] as const;
const MAX_PINNED_ITEMS = 6;
const HISTORY_CACHE_TTL_MS = 15 * 60 * 1000;

const EXPLORER_CATEGORIES: readonly ExplorerCategory[] = [
  {
    id: "weapons",
    titleEs: "Armas Meta",
    titleEn: "Meta Weapons",
    items: [
      {
        baseId: "T8_2H_CLEAVER_HELL",
        shortEs: "Espada tallada",
        shortEn: "Carving Sword",
        fullEs: "Espada tallada del anciano",
        fullEn: "Elder's Carving Sword",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_AXE_AVALON",
        shortEs: "Romperreinos",
        shortEn: "Realmbreaker",
        fullEs: "Romperreinos del anciano",
        fullEn: "Elder's Realmbreaker",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_SCYTHE_HELL",
        shortEs: "Guadaña infernal",
        shortEn: "Infernal Scythe",
        fullEs: "Guadaña infernal del anciano",
        fullEn: "Elder's Infernal Scythe",
        tierFlexible: true,
      },
      {
        baseId: "T8_MAIN_CURSEDSTAFF_AVALON",
        shortEs: "Invocador",
        shortEn: "Shadowcaller",
        fullEs: "Invocador de sombras del anciano",
        fullEn: "Elder's Shadowcaller",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_MACE_MORGANA",
        shortEs: "Camlann",
        shortEn: "Camlann Mace",
        fullEs: "Maza de Camlann del anciano",
        fullEn: "Elder's Camlann Mace",
        tierFlexible: true,
      },
      {
        baseId: "T8_MAIN_MACE_HELL",
        shortEs: "Íncubo",
        shortEn: "Incubus Mace",
        fullEs: "Maza de íncubo del anciano",
        fullEn: "Elder's Incubus Mace",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_HAMMER_AVALON",
        shortEs: "Mano Justicia",
        shortEn: "Hand of Justice",
        fullEs: "Mano de la justicia del anciano",
        fullEn: "Elder's Hand of Justice",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_RAM_KEEPER",
        shortEs: "Guardabosques",
        shortEn: "Grovekeeper",
        fullEs: "Guardabosques del anciano",
        fullEn: "Elder's Grovekeeper",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_HOLYSTAFF_HELL",
        shortEs: "Bastón caído",
        shortEn: "Fallen Staff",
        fullEs: "Bastón caído del anciano",
        fullEn: "Elder's Fallen Staff",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_NATURESTAFF_HELL",
        shortEs: "Plaga",
        shortEn: "Blight Staff",
        fullEs: "Bastón de plaga del anciano",
        fullEn: "Elder's Blight Staff",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_BOW_KEEPER",
        shortEs: "Arco de Badon",
        shortEn: "Bow of Badon",
        fullEs: "Arco de Badon del anciano",
        fullEn: "Elder's Bow of Badon",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_FROSTSTAFF_CRYSTAL",
        shortEs: "Permafrost",
        shortEn: "Permafrost",
        fullEs: "Prisma de escarcha del anciano",
        fullEn: "Elder's Permafrost Prism",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_FIRESTAFF_HELL",
        shortEs: "Azufre",
        shortEn: "Brimstone",
        fullEs: "Bastón de azufre del anciano",
        fullEn: "Elder's Brimstone Staff",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_ARCANE_RINGPAIR_AVALON",
        shortEs: "Bastón astral",
        shortEn: "Astral Staff",
        fullEs: "Bastón astral del anciano",
        fullEn: "Elder's Astral Staff",
        tierFlexible: true,
      },
    ],
  },
  {
    id: "armor",
    titleEs: "Armaduras",
    titleEn: "Armor",
    items: [
      {
        baseId: "T8_ARMOR_PLATE_SET2",
        shortEs: "Caballero",
        shortEn: "Knight Armor",
        fullEs: "Armadura de caballero del anciano",
        fullEn: "Elder's Knight Armor",
        tierFlexible: true,
      },
      {
        baseId: "T8_ARMOR_PLATE_SET3",
        shortEs: "Guardián",
        shortEn: "Guardian Armor",
        fullEs: "Armadura de guardián del anciano",
        fullEn: "Elder's Guardian Armor",
        tierFlexible: true,
      },
      {
        baseId: "T8_ARMOR_PLATE_UNDEAD",
        shortEs: "Judicador",
        shortEn: "Judicator",
        fullEs: "Armadura de judicador del anciano",
        fullEn: "Elder's Judicator Armor",
        tierFlexible: true,
      },
      {
        baseId: "T8_ARMOR_CLOTH_SET2",
        shortEs: "Clérigo",
        shortEn: "Cleric Robe",
        fullEs: "Túnica de clérigo del anciano",
        fullEn: "Elder's Cleric Robe",
        tierFlexible: true,
      },
      {
        baseId: "T8_ARMOR_LEATHER_MORGANA",
        shortEs: "Acechador",
        shortEn: "Stalker Jacket",
        fullEs: "Chaqueta de acechador del anciano",
        fullEn: "Elder's Stalker Jacket",
        tierFlexible: true,
      },
      {
        baseId: "T8_ARMOR_LEATHER_SET3",
        shortEs: "Asesino",
        shortEn: "Assassin Jacket",
        fullEs: "Chaqueta de asesino del anciano",
        fullEn: "Elder's Assassin Jacket",
        tierFlexible: true,
      },
      {
        baseId: "T8_ARMOR_LEATHER_SET1",
        shortEs: "Mercenario",
        shortEn: "Mercenary Jacket",
        fullEs: "Chaqueta de mercenario del anciano",
        fullEn: "Elder's Mercenary Jacket",
        tierFlexible: true,
      },
      {
        baseId: "T8_HEAD_CLOTH_MORGANA",
        shortEs: "Capucha maligna",
        shortEn: "Fiend Cowl",
        fullEs: "Hábito demoníaco del anciano",
        fullEn: "Elder's Fiend Cowl",
        tierFlexible: true,
      },
    ],
  },
  {
    id: "mounts",
    titleEs: "Monturas",
    titleEn: "Mounts",
    items: [
      {
        baseId: "T5_MOUNT_COUGAR_KEEPER",
        shortEs: "Garra veloz",
        shortEn: "Swiftclaw",
        fullEs: "Garra veloz ensillada",
        fullEn: "Saddled Swiftclaw",
      },
      {
        baseId: "T6_MOUNT_DIREWOLF",
        shortEs: "Huargo",
        shortEn: "Direwolf",
        fullEs: "Huargo ensillado",
        fullEn: "Saddled Direwolf",
      },
      {
        baseId: "T4_MOUNT_HORSE",
        shortEs: "Caballo T4",
        shortEn: "T4 Horse",
        fullEs: "Caballo de montar del adepto",
        fullEn: "Adept's Riding Horse",
        tierFlexible: true,
      },
      {
        baseId: "T8_MOUNT_ARMORED_HORSE",
        shortEs: "Blindado T8",
        shortEn: "Armored Horse",
        fullEs: "Caballo blindado del anciano",
        fullEn: "Elder's Armored Horse",
        tierFlexible: true,
      },
      {
        baseId: "T6_MOUNT_OX",
        shortEs: "Buey transp.",
        shortEn: "Transport Ox",
        fullEs: "Buey de transporte del maestro",
        fullEn: "Master's Transport Ox",
        tierFlexible: true,
      },
      {
        baseId: "T8_MOUNT_DIREBOAR",
        shortEs: "Jabalí temible",
        shortEn: "Direboar",
        fullEs: "Jabalí temible ensillado del anciano",
        fullEn: "Elder's Saddled Direboar",
      },
      {
        baseId: "T8_MOUNT_MAMMOTH_TRANSPORT",
        shortEs: "Mamut transp.",
        shortEn: "Mammoth",
        fullEs: "Mamut de transporte del anciano",
        fullEn: "Elder's Transport Mammoth",
      },
    ],
  },
  {
    id: "capes_bags",
    titleEs: "Capas y Bolsas",
    titleEn: "Capes & Bags",
    items: [
      {
        baseId: "T8_BAG",
        shortEs: "Bolsa",
        shortEn: "Bag",
        fullEs: "Bolsa del anciano",
        fullEn: "Elder's Bag",
        tierFlexible: true,
      },
      {
        baseId: "T8_CAPE",
        shortEs: "Capa base",
        shortEn: "Plain Cape",
        fullEs: "Capa del anciano",
        fullEn: "Elder's Cape",
        tierFlexible: true,
      },
      {
        baseId: "T8_CAPEITEM_FW_MARTLOCK",
        shortEs: "Martlock",
        shortEn: "Martlock Cape",
        fullEs: "Capa de Martlock del anciano",
        fullEn: "Elder's Martlock Cape",
        tierFlexible: true,
      },
      {
        baseId: "T8_CAPEITEM_FW_FORTSTERLING",
        shortEs: "Fort Sterling",
        shortEn: "Fort Sterling",
        fullEs: "Capa de Fort Sterling del anciano",
        fullEn: "Elder's Fort Sterling Cape",
        tierFlexible: true,
      },
      {
        baseId: "T8_CAPEITEM_FW_LYMHURST",
        shortEs: "Lymhurst",
        shortEn: "Lymhurst Cape",
        fullEs: "Capa de Lymhurst del anciano",
        fullEn: "Elder's Lymhurst Cape",
        tierFlexible: true,
      },
      {
        baseId: "T8_CAPEITEM_FW_BRIDGEWATCH",
        shortEs: "Bridgewatch",
        shortEn: "Bridgewatch",
        fullEs: "Capa de Bridgewatch del anciano",
        fullEn: "Elder's Bridgewatch Cape",
        tierFlexible: true,
      },
      {
        baseId: "T8_CAPEITEM_FW_THETFORD",
        shortEs: "Thetford",
        shortEn: "Thetford Cape",
        fullEs: "Capa de Thetford del anciano",
        fullEn: "Elder's Thetford Cape",
        tierFlexible: true,
      },
    ],
  },
  {
    id: "tools",
    titleEs: "Herramientas y Rastreo",
    titleEn: "Tools & Tracking",
    items: [
      {
        baseId: "T8_2H_TOOL_TRACKING",
        shortEs: "Kit rastreo",
        shortEn: "Tracking Kit",
        fullEs: "Kit de rastreo del anciano",
        fullEn: "Elder's Tracking Toolkit",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_TOOL_PICK",
        shortEs: "Pico",
        shortEn: "Pickaxe",
        fullEs: "Pico del anciano",
        fullEn: "Elder's Pickaxe",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_TOOL_AXE",
        shortEs: "Hacha leñador",
        shortEn: "Wood Axe",
        fullEs: "Hacha del anciano",
        fullEn: "Elder's Axe",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_TOOL_SICKLE",
        shortEs: "Hoz",
        shortEn: "Sickle",
        fullEs: "Hoz del anciano",
        fullEn: "Elder's Sickle",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_TOOL_KNIFE",
        shortEs: "Cuchillo piel",
        shortEn: "Skinning Knife",
        fullEs: "Cuchillo de desollador del anciano",
        fullEn: "Elder's Skinning Knife",
        tierFlexible: true,
      },
      {
        baseId: "T8_2H_TOOL_HAMMER",
        shortEs: "Martillo piedra",
        shortEn: "Stone Hammer",
        fullEs: "Martillo de piedra del anciano",
        fullEn: "Elder's Stone Hammer",
        tierFlexible: true,
      },
    ],
  },
  {
    id: "resources",
    titleEs: "Recursos y Consumibles",
    titleEn: "Resources & Consumables",
    items: [
      {
        baseId: "T8_ORE",
        shortEs: "Mineral",
        shortEn: "Ore",
        fullEs: "Mineral de adamantio",
        fullEn: "Adamantium Ore",
        tierFlexible: true,
      },
      {
        baseId: "T8_METALBAR",
        shortEs: "Lingote",
        shortEn: "Metal Bar",
        fullEs: "Lingote de acero de adamantio",
        fullEn: "Adamantium Steel Bar",
        tierFlexible: true,
      },
      {
        baseId: "T8_PLANKS",
        shortEs: "Tablones",
        shortEn: "Planks",
        fullEs: "Tablones de madera blanca",
        fullEn: "Whitewood Planks",
        tierFlexible: true,
      },
      {
        baseId: "T8_CLOTH",
        shortEs: "Tela",
        shortEn: "Cloth",
        fullEs: "Tela barroca",
        fullEn: "Baroque Cloth",
        tierFlexible: true,
      },
      {
        baseId: "T8_LEATHER",
        shortEs: "Cuero",
        shortEn: "Leather",
        fullEs: "Cuero fortificado",
        fullEn: "Fortified Leather",
        tierFlexible: true,
      },
      {
        baseId: "T8_STONEBLOCK",
        shortEs: "Bloque piedra",
        shortEn: "Stone Block",
        fullEs: "Bloque de mármol",
        fullEn: "Marble Block",
        tierFlexible: true,
      },
      {
        baseId: "T8_RUNE",
        shortEs: "Runa",
        shortEn: "Rune",
        fullEs: "Runa del anciano",
        fullEn: "Elder's Rune",
        tierFlexible: true,
      },
      {
        baseId: "T8_SOUL",
        shortEs: "Alma",
        shortEn: "Soul",
        fullEs: "Alma del anciano",
        fullEn: "Elder's Soul",
        tierFlexible: true,
      },
      {
        baseId: "T8_RELIC",
        shortEs: "Reliquia",
        shortEn: "Relic",
        fullEs: "Reliquia del anciano",
        fullEn: "Elder's Relic",
        tierFlexible: true,
      },
      {
        baseId: "T8_MEAL_STEW",
        shortEs: "Estofado",
        shortEn: "Beef Stew",
        fullEs: "Estofado de ternera",
        fullEn: "Beef Stew",
      },
      {
        baseId: "T8_POTION_REVIVE",
        shortEs: "Poción gigante",
        shortEn: "Gigantify Pot",
        fullEs: "Poción de agigantamiento mayor",
        fullEn: "Major Gigantify Potion",
      },
      {
        baseId: "T4_SKILLBOOK_STANDARD",
        shortEs: "Tomo conoc.",
        shortEn: "Tome of Insight",
        fullEs: "Tomo de conocimiento",
        fullEn: "Tome of Insight",
      },
    ],
  },
];

function enchantBadgeTone(enchant: number): string {
  switch (enchant) {
    case 1:
      return "border-emerald-400/40 bg-emerald-400/14 text-emerald-300";
    case 2:
      return "border-sky-400/40 bg-sky-400/14 text-sky-300";
    case 3:
      return "border-purple-400/45 bg-purple-400/16 text-purple-300";
    case 4:
      return "border-amber-400/50 bg-amber-400/16 text-amber-200";
    default:
      return "border-white/[0.14] bg-white/[0.06] text-zinc-100";
  }
}

function qualityBadgeTone(quality: number): string {
  switch (quality) {
    case 5:
      return "border-amber-400/30 bg-amber-400/12 text-amber-200";
    case 4:
      return "border-sky-400/30 bg-sky-400/12 text-sky-300";
    case 3:
      return "border-violet-400/30 bg-violet-400/12 text-violet-300";
    case 2:
      return "border-emerald-400/30 bg-emerald-400/10 text-emerald-300";
    default:
      return "border-white/[0.1] bg-white/[0.05] text-zinc-300";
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
    null,
  );
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);
  const [highlightIdx, setHighlightIdx] = useState(0);

  // Never auto-load a hardcoded item on entry: show the visual Explorador rápido first.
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
    api
      .getMarketCatalogStatus()
      .then((st) => {
        if (active) setCatalogStatus(st);
      })
      .catch(() => {
        /* ignore outside Tauri */
      });
    api
      .ensureMarketCatalog(false)
      .then((st) => {
        if (active) setCatalogStatus(st);
      })
      .catch(() => {
        /* ignore outside Tauri */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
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
  }, [searchQuery, tierFilter, catalogStatus?.total_items]);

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

  const supportsEnchantment = useMemo(() => {
    if (!focusedItem) return true;
    return (
      focusedItem.supportsEnchantment &&
      itemSupportsEnchantment(focusedItem.baseId)
    );
  }, [focusedItem]);

  const effectiveEnchantment = supportsEnchantment ? enchantment : 0;

  const effectiveItemId = useMemo(() => {
    if (!focusedItem) return "";
    return buildEnchantedItemId(focusedItem.baseId, effectiveEnchantment);
  }, [focusedItem, effectiveEnchantment]);

  const supportsQuality = useMemo(() => {
    if (!focusedItem || !effectiveItemId) return true;
    return (
      focusedItem.supportsQuality && itemSupportsQuality(effectiveItemId)
    );
  }, [focusedItem, effectiveItemId]);

  const effectiveQuality = supportsQuality ? quality : 1;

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
        setResponse(null);
        setHistoryData(null);
        setCooldownRemaining(0);
        return;
      }

      const seq = ++requestSeqRef.current;

      // Phase 1: Serve any cached SQLite rows immediately so switching items never flashes blank.
      if (!forceLive) {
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
            setResponse(cached);
            setCooldownRemaining(0);
          }
        } catch {
          /* continue to live check */
        }
      }

      if (seq !== requestSeqRef.current) return;

      // Phase 2: Let Rust verify per-mode SQLite freshness and hit AODP live if needed.
      setLoading(true);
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
        setResponse(data);
        setCooldownRemaining(
          data.rate_limited ? Math.max(0, data.cooldown_secs || 5) : 0,
        );
      } catch (err) {
        if (seq === requestSeqRef.current) onNotifyRef.current(String(err));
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
          historyCacheRef.current.set(cacheKey, {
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
    const supportsEnch =
      item.supports_enchantment !== false &&
      itemSupportsEnchantment(cleanBase);

    if (focusedBaseIdRef.current !== cleanBase) {
      setQuality(0);
    }

    setFocusedItem({
      baseId: cleanBase,
      nameEn: item.name_en.replace(/\s+\.[1-4]$/, ""),
      nameEs: item.name_es.replace(/\s+\.[1-4]$/, ""),
      supportsQuality: supportsQ,
      supportsEnchantment: supportsEnch,
    });
    if (!supportsEnch) {
      setEnchantment(0);
    } else if (parsedEnch > 0) {
      setEnchantment(parsedEnch);
    }
    setSelectionNonce((n) => n + 1);
    setSearchQuery("");
    setDropdownOpen(false);
  }, []);

  const selectExplorerTile = useCallback(
    async (tile: ExplorerTile) => {
      const targetId =
        tile.tierFlexible && tierFilter !== null
          ? (replaceItemTier(tile.baseId, tierFilter) ?? tile.baseId)
          : tile.baseId;
      const cleanBase = stripEnchantmentFromItemId(targetId);
      const supportsQ = itemSupportsQuality(cleanBase);
      const supportsEnch = itemSupportsEnchantment(cleanBase);

      let resolvedEs = tile.fullEs;
      let resolvedEn = tile.fullEn;
      try {
        const hit = await api.lookupCatalogItem(cleanBase);
        if (hit) {
          resolvedEs = hit.name_es.replace(/\s+\.[1-4]$/, "");
          resolvedEn = hit.name_en.replace(/\s+\.[1-4]$/, "");
        }
      } catch {
        /* fallback to static tile label */
      }

      setQuality(0);
      setFocusedItem({
        baseId: cleanBase,
        nameEn: resolvedEn,
        nameEs: resolvedEs,
        supportsQuality: supportsQ,
        supportsEnchantment: supportsEnch,
      });
      if (!supportsEnch) {
        setEnchantment(0);
      }
      setSelectionNonce((n) => n + 1);
      setSearchQuery("");
      setDropdownOpen(false);
    },
    [tierFilter],
  );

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
        const supportsEnch =
          hit.supports_enchantment !== false &&
          itemSupportsEnchantment(cleanBase);
        setFocusedItem({
          baseId: cleanBase,
          nameEn: hit.name_en.replace(/\s+\.[1-4]$/, ""),
          nameEs: hit.name_es.replace(/\s+\.[1-4]$/, ""),
          supportsQuality: supportsQ,
          supportsEnchantment: supportsEnch,
        });
        if (!supportsEnch) {
          setEnchantment(0);
        }
        setSelectionNonce((n) => n + 1);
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
        const immediate = await api.searchMarketCatalog(
          trimmed,
          tierFilter,
          12,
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
      setPinnedItems((prev) => prev.filter((p) => p.itemId !== effectiveItemId));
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
    });
    setEnchantment(pinned.supportsEnchantment ? pinned.enchantment : 0);
    setSelectionNonce((n) => n + 1);
  }

  function removePinnedItem(itemId: string) {
    setPinnedItems((prev) => prev.filter((p) => p.itemId !== itemId));
  }

  function handleBackToExplorer() {
    requestSeqRef.current += 1;
    historySeqRef.current += 1;
    setFocusedItem(null);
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
    if (
      response.warning.toLowerCase().includes("sin cotizaciones recientes")
    ) {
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
                const itemEnchOk =
                  item.supports_enchantment !== false &&
                  itemSupportsEnchantment(item.item_id);
                const itemQualOk =
                  item.supports_quality !== false &&
                  itemSupportsQuality(item.item_id);
                const previewEnch =
                  parseEnchantmentFromItemId(item.item_id) ||
                  (itemEnchOk ? effectiveEnchantment : 0);
                const previewId = buildEnchantedItemId(
                  item.item_id,
                  previewEnch,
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
                      size={36}
                      alt={primary}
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
    <div className="space-y-4 pb-6">
      <PageHeader title={t.marketTitle} />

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
              <span>
                {isEs ? "Explorar catálogo" : "Explore catalog"}
              </span>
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
              <div
                ref={searchBoxRef}
                className="relative min-w-[220px] flex-1"
              >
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
                      [0, 1, 2, 3, 4].map((lvl) => (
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

          {/* Visual Explorador rápido (when no item is selected) */}
          {!focusedItem ? (
            <div className="space-y-5 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">
                    {isEs ? "Explorador rápido" : "Quick explorer"}
                  </h3>
                  <p className="mt-0.5 text-[12.5px] text-zinc-400">
                    {isEs
                      ? "Busca cualquier objeto arriba o pulsa un icono para ver precios por ciudad y tendencia."
                      : "Search any item above or click an icon to inspect city quotes and price trends."}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111113] px-2.5 py-1 text-[12px] text-zinc-300">
                  <Globe className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{serverLabel(server, language)}</span>
                </span>
              </div>

              {/* Pinned section first if user has pinned items */}
              {pinnedItems.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[12px] font-semibold tracking-wider text-zinc-400 uppercase">
                      {isEs ? "Fijados" : "Pinned"}
                    </h4>
                    <span className="tabular-nums text-[11.5px] text-zinc-500">
                      {pinnedItems.length}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8">
                    {pinnedItems.map((pinned) => {
                      const label = isEs ? pinned.nameEs : pinned.nameEn;
                      const tier = parseItemTier(pinned.itemId);
                      return (
                        <div
                          key={pinned.itemId}
                          className="group relative flex flex-col items-center rounded-lg border border-white/[0.1] bg-[#111113] p-2.5 text-center transition-all hover:border-white/[0.24] hover:bg-[#161619]"
                        >
                          <button
                            type="button"
                            onClick={() => removePinnedItem(pinned.itemId)}
                            aria-label={`Unpin ${label}`}
                            className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.08] hover:text-zinc-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => focusPinnedItem(pinned)}
                            className="flex w-full flex-col items-center gap-1.5"
                          >
                            <div className="relative">
                              <AlbionItemIcon
                                itemId={pinned.itemId}
                                size={52}
                                alt={label}
                              />
                              {tier > 0 && (
                                <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-[#09090B] px-1 py-0.5 text-[9.5px] font-bold leading-none text-zinc-200">
                                  T{tier}
                                  {pinned.enchantment > 0
                                    ? `.${pinned.enchantment}`
                                    : ""}
                                </span>
                              )}
                            </div>
                            <span className="line-clamp-1 w-full text-[11.5px] font-medium text-zinc-200 group-hover:text-white">
                              {label}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Dota 2 Heroes-inspired category icon grids */}
              <div className="space-y-5">
                {EXPLORER_CATEGORIES.map((category) => (
                  <section key={category.id} className="space-y-2.5">
                    <div className="flex items-center justify-between border-b border-white/[0.06] pb-1.5">
                      <h4 className="text-[12px] font-semibold tracking-wider text-zinc-400 uppercase">
                        {isEs ? category.titleEs : category.titleEn}
                      </h4>
                      <span className="tabular-nums text-[11px] text-zinc-600">
                        {category.items.length}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8">
                      {category.items.map((tile) => {
                        const effectiveBase =
                          tile.tierFlexible && tierFilter !== null
                            ? (replaceItemTier(tile.baseId, tierFilter) ??
                              tile.baseId)
                            : tile.baseId;
                        const tileTier = parseItemTier(effectiveBase);
                        const tileEnchOk = itemSupportsEnchantment(effectiveBase);
                        const previewId = buildEnchantedItemId(
                          effectiveBase,
                          tileEnchOk ? enchantment : 0,
                        );
                        const shortLabel = isEs ? tile.shortEs : tile.shortEn;

                        return (
                          <button
                            key={tile.baseId}
                            type="button"
                            onClick={() => void selectExplorerTile(tile)}
                            title={isEs ? tile.fullEs : tile.fullEn}
                            className="wl-animate-card group flex flex-col items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111113] p-2.5 text-center transition-all duration-150 hover:border-white/[0.22] hover:bg-[#161619]"
                          >
                            <div className="relative transition-transform duration-150 group-hover:scale-[1.06]">
                              <AlbionItemIcon
                                itemId={previewId}
                                size={52}
                                alt={shortLabel}
                              />
                              {tileTier > 0 && (
                                <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-[#09090B] px-1 py-0.5 text-[9.5px] font-bold leading-none text-zinc-200">
                                  T{tileTier}
                                  {tileEnchOk && enchantment > 0
                                    ? `.${enchantment}`
                                    : ""}
                                </span>
                              )}
                            </div>
                            <span className="line-clamp-1 w-full text-[11.5px] font-medium text-zinc-300 transition-colors group-hover:text-white">
                              {shortLabel}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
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
                      <h3 className="truncate text-xl font-bold leading-tight tracking-tight text-zinc-50 sm:text-2xl">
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
                    <div className="tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight text-amber-300">
                      {activeItem && activeItem.cheapest_sell_price > 0
                        ? formatSilver(activeItem.cheapest_sell_price, language)
                        : "—"}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-300">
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
                    <div className="tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight text-amber-300">
                      {activeItem && activeItem.highest_buy_price > 0
                        ? formatSilver(activeItem.highest_buy_price, language)
                        : "—"}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-300">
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
                    <div className="tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight text-amber-300">
                      {activeItem && activeItem.black_market_buy_price > 0
                        ? formatSilver(
                            activeItem.black_market_buy_price,
                            language,
                          )
                        : "—"}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-zinc-300">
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
                      className={`tabular-nums mt-1.5 truncate text-2xl font-bold leading-none tracking-tight ${
                        activeItem && activeItem.arbitrage_profit_silver > 0
                          ? "text-[#34D399]"
                          : "text-zinc-500"
                      }`}
                    >
                      {activeItem && activeItem.arbitrage_profit_silver > 0
                        ? `+${formatSilver(activeItem.arbitrage_profit_silver, language)}`
                        : "—"}
                    </div>
                    <div className="tabular-nums mt-1.5 text-[12px] text-zinc-400">
                      {marginPct ? (
                        <span className="font-semibold text-[#6EE7B7]">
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
                          <RefreshCw className="h-3 w-3 animate-spin text-sky-400" />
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
                    {allCitiesZero && !loading && !isPriceRateLimited && (
                      <div className="mb-3 flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3.5 py-2 text-[12.5px] text-zinc-300">
                        <Info className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <span>{t.marketEmptyServer}</span>
                      </div>
                    )}

                    {nonEmptyWarning && (
                      <div className="mb-3 flex items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3.5 py-2 text-[12.5px] text-zinc-300">
                        <Info className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <span>{nonEmptyWarning}</span>
                      </div>
                    )}

                    {!activeItem ? (
                      <div className="flex items-center justify-center py-10 text-[13px] text-zinc-300">
                        <RefreshCw className="mr-2 h-4 w-4 animate-spin text-sky-400" />
                        {isEs ? "Consultando precios..." : "Fetching prices..."}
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
                                        ? "bg-emerald-400/[0.05] hover:bg-emerald-400/[0.09]"
                                        : "hover:bg-white/[0.03]"
                                  }`}
                                >
                                  <td className="py-2.5 pr-3">
                                    <div className="flex items-center gap-2">
                                      <span
                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                          isBestSell
                                            ? "bg-emerald-400"
                                            : isBM && q.buy_price_max > 0
                                              ? "bg-sky-400"
                                              : hasPrice
                                                ? "bg-zinc-500"
                                                : "bg-zinc-700"
                                        }`}
                                      />
                                      <span
                                        className={`font-medium ${
                                          hasPrice
                                            ? "text-zinc-50"
                                            : "text-zinc-500"
                                        }`}
                                      >
                                        {q.city}
                                      </span>
                                    </div>
                                  </td>
                                  <td
                                    className={`tabular-nums py-2.5 pr-3 text-right ${
                                      isBestSell
                                        ? "font-bold text-[#34D399]"
                                        : hasPrice
                                          ? "font-medium text-zinc-100"
                                          : "text-zinc-600"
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
                                        ? "font-bold text-amber-300"
                                        : hasPrice
                                          ? "font-medium text-zinc-100"
                                          : "text-zinc-600"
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
                                        : "text-zinc-600"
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
