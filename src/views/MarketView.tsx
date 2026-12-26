import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
  Filter,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { MarketplaceBoard } from "../components/MarketplaceBoard";
import { KpiCard, PageHeader, Panel, SubTabBar } from "../components/ui";
import { formatSilver, qualityLabel, serverLabel, TEXT } from "../lib/i18n";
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
  defaultServer: AlbionServer;
  playerName?: string | null;
  onNotify: (msg: string) => void;
}

type MarketSubTab = "search" | "marketplace";

interface FocusedItemRef {
  baseId: string;
  nameEn: string;
  nameEs: string;
  supportsQuality: boolean;
}

interface PinnedItem {
  itemId: string;
  baseId: string;
  enchantment: number;
  nameEn: string;
  nameEs: string;
  supportsQuality: boolean;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];
const TIERS = [4, 5, 6, 7, 8] as const;
const QUALITIES = [1, 2, 3, 4, 5] as const;
const MAX_PINNED_ITEMS = 4;
const QUERY_DEBOUNCE_MS = 450;

const ENCHANTABLE_RESOURCE_STEMS = new Set([
  "ORE",
  "WOOD",
  "FIBER",
  "HIDE",
  "PLANKS",
  "METALBAR",
  "CLOTH",
  "LEATHER",
]);

const RESOURCE_STEMS = [
  "ORE",
  "WOOD",
  "FIBER",
  "HIDE",
  "ROCK",
  "PLANKS",
  "METALBAR",
  "CLOTH",
  "LEATHER",
  "STONEBLOCK",
];

const NON_QUALITY_PREFIXES = [
  "RUNE",
  "SOUL",
  "RELIC",
  "SHARD_",
  "POTION_",
  "MEAL_",
  "SKILLBOOK_",
  "TOKEN_",
  "ARTEFACT_",
  "ARTIFACT_",
  "JOURNAL_",
  "FARM_",
  "FISH_",
  "FISHINGBAIT_",
  "ESSENCE",
  "TREASURE_",
  "SILVERBAG_",
  "TRASH",
  "CREST_",
  "FACTION_",
  "QUESTITEM_",
  "ALCHEMY_",
  "HERB_",
  "LOOTCHEST_",
  "RANDOM_DUNGEON_",
  "DUNGEON_TOKEN",
  "ROYAL_SIGIL",
  "SIGIL_",
  "HEART_",
  "CARROT",
  "BEAN",
  "WHEAT",
  "TURNIP",
  "CABBAGE",
  "POTATO",
  "CORN",
  "PUMPKIN",
  "MILK",
  "EGG",
  "BUTTER",
  "FLOUR",
  "BREAD",
  "MEAT",
  "AGARIC",
  "COMFREY",
  "BURDOCK",
  "TEASEL",
  "FOXGLOVE",
  "MULLEIN",
  "YARROW",
];

function stripTierPrefix(baseId: string): string {
  const upper = baseId.trim().toUpperCase().split("@")[0];
  return /^T[1-8]_/.test(upper) ? upper.slice(3) : upper;
}

function itemSupportsQuality(itemId: string): boolean {
  const rest = stripTierPrefix(itemId);
  for (const stem of RESOURCE_STEMS) {
    if (
      rest === stem ||
      rest.startsWith(`${stem}_LEVEL`) ||
      rest.startsWith(`${stem}_`)
    ) {
      return false;
    }
  }
  if (NON_QUALITY_PREFIXES.some((prefix) => rest.startsWith(prefix))) {
    return false;
  }
  if (
    rest.includes("_TOKEN") ||
    rest.includes("TOKEN_") ||
    rest.includes("_ARTEFACT") ||
    rest.includes("_ARTIFACT") ||
    rest.includes("_JOURNAL") ||
    rest.includes("_SEED") ||
    rest.includes("_BABY") ||
    rest.includes("_ESSENCE")
  ) {
    return false;
  }
  return true;
}

function buildEnchantedItemId(baseId: string, enchantment: number): string {
  const clean = baseId.trim().toUpperCase();
  if (!clean) return "";
  if (enchantment <= 0 || clean.includes("@") || clean.includes("_LEVEL")) {
    return clean;
  }
  const rest = stripTierPrefix(clean);
  if (ENCHANTABLE_RESOURCE_STEMS.has(rest)) {
    return `${clean}_LEVEL${enchantment}@${enchantment}`;
  }
  if (rest === "ROCK" || rest === "STONEBLOCK") {
    return clean;
  }
  return `${clean}@${enchantment}`;
}

const DEFAULT_FOCUSED_ITEM: FocusedItemRef = {
  baseId: "T8_2H_CLEAVER_HELL",
  nameEn: "Elder's Carving Sword",
  nameEs: "Espada tallada del anciano",
  supportsQuality: true,
};

export function MarketView({
  language,
  defaultServer,
  playerName = null,
  onNotify,
}: MarketViewProps) {
  const t = TEXT[language];
  const [marketTab, setMarketTab] = useState<MarketSubTab>("search");
  const [server, setServer] = useState<AlbionServer>(defaultServer);
  const [searchQuery, setSearchQuery] = useState("");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [enchantment, setEnchantment] = useState<number>(0);
  const [quality, setQuality] = useState<number>(1);
  const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(
    null,
  );
  const [catalogSyncing, setCatalogSyncing] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);

  const [focusedItem, setFocusedItem] = useState<FocusedItemRef | null>(
    DEFAULT_FOCUSED_ITEM,
  );
  const [pinnedItems, setPinnedItems] = useState<PinnedItem[]>([]);

  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<MarketQueryResponse | null>(null);

  const [historyDays, setHistoryDays] = useState<7 | 30>(7);
  const [historyCity, setHistoryCity] = useState<string>("avg");
  const [historyData, setHistoryData] = useState<MarketHistoryResponse | null>(
    null,
  );

  const searchBoxRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const lastHistoryKeyRef = useRef<string>("");

  useEffect(() => {
    setServer(defaultServer);
  }, [defaultServer]);

  useEffect(() => {
    let active = true;
    setCatalogSyncing(true);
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
      })
      .finally(() => {
        if (active) setCatalogSyncing(false);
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
          setCatalogMatches(matches);
          setHighlightIdx(0);
        })
        .catch(() => {
          if (active) setCatalogMatches([]);
        });
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, tierFilter, catalogStatus?.total_items]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (
        searchBoxRef.current &&
        !searchBoxRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const effectiveItemId = useMemo(() => {
    if (!focusedItem) return "";
    return buildEnchantedItemId(focusedItem.baseId, enchantment);
  }, [focusedItem, enchantment]);

  const supportsQuality = useMemo(() => {
    if (!effectiveItemId) return true;
    return itemSupportsQuality(effectiveItemId);
  }, [effectiveItemId]);

  const effectiveQuality = supportsQuality ? quality : 1;

  const queryFocusedItem = useCallback(
    async (
      itemId: string,
      targetServer: AlbionServer,
      targetQuality: number,
      days: 7 | 30,
      forceLive: boolean,
    ) => {
      if (!itemId) {
        setResponse(null);
        setHistoryData(null);
        return;
      }

      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const data = await api.fetchMarketPrices({
          server: targetServer,
          item_ids: [itemId],
          locations: [],
          quality: targetQuality,
          force_refresh: forceLive,
        });
        if (seq !== requestSeqRef.current) return;
        setResponse(data);

        const histKey = `${targetServer}|${itemId}|${targetQuality}|${days}`;
        if (forceLive || lastHistoryKeyRef.current !== histKey) {
          try {
            const hist = await api.fetchMarketHistory({
              server: targetServer,
              item_id: itemId,
              locations: [],
              quality: targetQuality,
              days,
            });
            if (seq !== requestSeqRef.current) return;
            setHistoryData(hist);
            setHistoryCity("avg");
            lastHistoryKeyRef.current = histKey;
          } catch {
            if (seq === requestSeqRef.current) setHistoryData(null);
          }
        }
      } catch (err) {
        if (seq === requestSeqRef.current) onNotify(String(err));
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (!effectiveItemId) return;
    const timer = setTimeout(() => {
      void queryFocusedItem(
        effectiveItemId,
        server,
        effectiveQuality,
        historyDays,
        false,
      );
    }, QUERY_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    effectiveItemId,
    server,
    effectiveQuality,
    historyDays,
    queryFocusedItem,
  ]);

  function selectCatalogItem(item: CatalogItem) {
    const supportsQ =
      item.supports_quality !== undefined
        ? item.supports_quality
        : itemSupportsQuality(item.item_id);
    setFocusedItem({
      baseId: item.item_id,
      nameEn: item.name_en,
      nameEs: item.name_es,
      supportsQuality: supportsQ,
    });
    if (item.item_id.includes("@") || item.item_id.includes("_LEVEL")) {
      setEnchantment(0);
    }
    setSearchQuery("");
    setDropdownOpen(false);
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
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
            historyDays,
            false,
          );
        }
        return;
      }
      const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
      if (chosen) {
        selectCatalogItem(chosen);
        return;
      }
      const rawUpper = trimmed.toUpperCase();
      if (/^T[1-8]_[A-Z0-9_]+(@[1-4])?$/.test(rawUpper)) {
        selectCatalogItem({
          item_id: rawUpper,
          name_en: rawUpper,
          name_es: rawUpper,
          category: "Item",
          tier: Number(rawUpper[1]) || 0,
          supports_quality: itemSupportsQuality(rawUpper),
        });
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
        language === "es"
          ? `Máximo ${MAX_PINNED_ITEMS} objetos fijados.`
          : `Maximum ${MAX_PINNED_ITEMS} pinned items.`,
      );
      return;
    }
    const enchSuffix =
      enchantment > 0 && !focusedItem.baseId.includes("@")
        ? ` .${enchantment}`
        : "";
    setPinnedItems((prev) => [
      ...prev,
      {
        itemId: effectiveItemId,
        baseId: focusedItem.baseId,
        enchantment,
        nameEn: `${focusedItem.nameEn}${enchSuffix}`,
        nameEs: `${focusedItem.nameEs}${enchSuffix}`,
        supportsQuality,
      },
    ]);
  }

  function focusPinnedItem(pinned: PinnedItem) {
    setFocusedItem({
      baseId: pinned.baseId,
      nameEn: pinned.nameEn.replace(/\s+\.[1-4]$/, ""),
      nameEs: pinned.nameEs.replace(/\s+\.[1-4]$/, ""),
      supportsQuality: pinned.supportsQuality,
    });
    setEnchantment(pinned.enchantment);
  }

  function removePinnedItem(itemId: string) {
    setPinnedItems((prev) => prev.filter((p) => p.itemId !== itemId));
  }

  async function handleRefreshCatalog() {
    setCatalogSyncing(true);
    try {
      const st = await api.ensureMarketCatalog(true);
      setCatalogStatus(st);
      onNotify(
        st.warning ??
          (language === "es"
            ? `Catálogo actualizado (${formatSilver(st.total_items, language)}).`
            : `Catalog updated (${formatSilver(st.total_items, language)}).`),
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setCatalogSyncing(false);
    }
  }

  const activeItem = useMemo(() => {
    if (!response || response.items.length === 0) return null;
    return (
      response.items.find((i) => i.item_id === effectiveItemId) ??
      response.items[0]
    );
  }, [response, effectiveItemId]);

  const historyRows = useMemo(() => {
    if (!historyData) return [];
    const pts =
      historyCity === "avg"
        ? historyData.aggregated
        : historyData.series.find((s) => s.city === historyCity)?.points ?? [];
    return [...pts]
      .reverse()
      .slice(0, 10)
      .map((pt) => ({
        date: pt.timestamp.slice(5, 10),
        avg_price: pt.avg_price,
        item_count: pt.item_count,
      }));
  }, [historyData, historyCity]);

  const isRateLimited = Boolean(
    response?.rate_limited || historyData?.rate_limited,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.marketTitle}
        actions={
          marketTab === "search" ? (
            <button
              type="button"
              disabled={catalogSyncing}
              onClick={() => void handleRefreshCatalog()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${catalogSyncing ? "animate-spin" : ""}`}
              />
              <span>{t.refreshCatalogBtn}</span>
            </button>
          ) : undefined
        }
      />

      <SubTabBar<MarketSubTab>
        tabs={[
          {
            id: "search",
            label: t.marketTabSearch,
            icon: Search,
          },
          {
            id: "marketplace",
            label: t.marketTabMarketplace,
            icon: Store,
          },
        ]}
        activeTab={marketTab}
        onChange={setMarketTab}
      />

      {marketTab === "marketplace" ? (
        <MarketplaceBoard
          language={language}
          server={server}
          playerName={playerName}
          onNotify={onNotify}
        />
      ) : (
        <>
      {/* Search & Filters */}
      <Panel className="space-y-4 p-5">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div ref={searchBoxRef} className="relative lg:col-span-5">
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {language === "es"
                ? "Buscar objeto o recurso"
                : "Search item or resource"}
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#8E8E93]" />
              <input
                value={searchQuery}
                onFocus={() => setDropdownOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setDropdownOpen(true);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder={t.searchItemPlaceholder}
                className="wl-input w-full rounded-lg py-2 pr-8 pl-9 text-[13.5px]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setDropdownOpen(false);
                  }}
                  className="absolute top-2.5 right-2.5 text-[#8E8E93] hover:text-[#FAFAFA]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {dropdownOpen && searchQuery.trim().length > 0 && (
              <div className="absolute right-0 left-0 z-30 mt-2 max-h-80 overflow-y-auto rounded-xl border border-white/[0.12] bg-[#111113] p-1.5 shadow-2xl">
                {catalogMatches.length === 0 ? (
                  <div className="space-y-2.5 px-3 py-3 text-[13px] text-[#8E8E93]">
                    <p>
                      {tierFilter !== null
                        ? language === "es"
                          ? `Sin resultados en T${tierFilter}.`
                          : `No matches in T${tierFilter}.`
                        : language === "es"
                          ? "Sin resultados."
                          : "No matches."}
                    </p>
                    {tierFilter !== null && (
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setTierFilter(null);
                        }}
                        className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>{t.searchAllTiersHint}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  catalogMatches.map((item, idx) => {
                    const previewId = buildEnchantedItemId(
                      item.item_id,
                      enchantment,
                    );
                    const primary =
                      language === "es" ? item.name_es : item.name_en;
                    const secondary =
                      language === "es" ? item.name_en : item.name_es;
                    const active = idx === highlightIdx;
                    return (
                      <button
                        key={item.item_id}
                        type="button"
                        onMouseEnter={() => setHighlightIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          selectCatalogItem(item);
                        }}
                        className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          active
                            ? "bg-[#17171A] text-[#FAFAFA]"
                            : "text-[#FAFAFA] hover:bg-[#17171A]/70"
                        }`}
                      >
                        <AlbionItemIcon
                          itemId={previewId}
                          quality={item.supports_quality ? effectiveQuality : 1}
                          size={34}
                          alt={primary}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13.5px] font-medium">
                            {primary}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 truncate text-[11.5px] text-[#8E8E93]">
                            {secondary !== primary && (
                              <span className="truncate">{secondary}</span>
                            )}
                            <span className="code-mono">{item.item_id}</span>
                          </div>
                        </div>
                        {item.tier > 0 && (
                          <span className="tabular-nums shrink-0 rounded border border-white/[0.08] bg-[#08080A] px-1.5 py-0.5 text-[11px] font-semibold text-[#FAFAFA]">
                            T{item.tier}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-2">
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {language === "es" ? "Servidor" : "Server"}
            </label>
            <select
              value={server}
              onChange={(e) => setServer(e.target.value as AlbionServer)}
              className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
            >
              {SERVERS.map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.tierLabel}
            </label>
            <select
              value={tierFilter ?? "all"}
              onChange={(e) =>
                setTierFilter(
                  e.target.value === "all" ? null : Number(e.target.value),
                )
              }
              className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
            >
              <option value="all">{t.tierAll}</option>
              {TIERS.map((tier) => (
                <option key={tier} value={tier}>
                  Tier {tier}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-1">
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.enchantLabel}
            </label>
            <select
              value={enchantment}
              onChange={(e) => setEnchantment(Number(e.target.value))}
              className="wl-input tabular-nums w-full rounded-lg px-2.5 py-2 text-[13.5px]"
            >
              {[0, 1, 2, 3, 4].map((lvl) => (
                <option key={lvl} value={lvl}>
                  .{lvl}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.qualityLabel}
            </label>
            <select
              value={effectiveQuality}
              disabled={!supportsQuality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
              title={!supportsQuality ? t.qualityFixedNote : undefined}
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q} · {qualityLabel(q, language)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Actions Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {tierFilter !== null && (
              <button
                type="button"
                onClick={() => setTierFilter(null)}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#17171A] px-2.5 py-1 text-[12px] font-medium text-[#FAFAFA]"
              >
                <Filter className="h-3 w-3 text-[#8E8E93]" />
                <span>
                  {t.tierNarrowingPrefix} T{tierFilter}
                </span>
                <X className="h-3 w-3 text-[#8E8E93]" />
              </button>
            )}
            {!supportsQuality && focusedItem && (
              <span className="text-[12px] text-[#8E8E93]">
                {t.qualityFixedNote}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {focusedItem && (
              <button
                type="button"
                onClick={togglePinCurrent}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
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
            )}

            <button
              type="button"
              disabled={loading || !effectiveItemId}
              onClick={() =>
                void queryFocusedItem(
                  effectiveItemId,
                  server,
                  effectiveQuality,
                  historyDays,
                  true,
                )
              }
              className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>{t.forceRefresh}</span>
            </button>
          </div>
        </div>

        {/* Pinned Items Strip */}
        {pinnedItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3">
            <span className="tabular-nums text-[12px] text-[#8E8E93]">
              {t.pinnedStripLabel} ({pinnedItems.length}/{MAX_PINNED_ITEMS}):
            </span>
            {pinnedItems.map((item) => {
              const isFocused = item.itemId === effectiveItemId;
              const label = language === "es" ? item.nameEs : item.nameEn;
              return (
                <div
                  key={item.itemId}
                  className={`inline-flex items-center gap-2 rounded-lg border py-1 pr-2 pl-1.5 text-[12px] font-medium transition-colors ${
                    isFocused
                      ? "border-white/[0.2] bg-[#17171A] text-[#FAFAFA]"
                      : "border-white/[0.07] bg-[#08080A] text-[#8E8E93] hover:text-[#FAFAFA]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => focusPinnedItem(item)}
                    className="inline-flex items-center gap-2"
                  >
                    <AlbionItemIcon
                      itemId={item.itemId}
                      quality={item.supportsQuality ? effectiveQuality : 1}
                      size={20}
                      alt={label}
                    />
                    <span className="max-w-44 truncate">{label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Unpin ${item.itemId}`}
                    onClick={() => removePinnedItem(item.itemId)}
                    className="text-[#8E8E93] hover:text-[#FAFAFA]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {/* Active Item Results */}
      {activeItem ? (
        <div className="space-y-5">
          {/* Item Header */}
          <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex items-center gap-3.5">
              <AlbionItemIcon
                itemId={activeItem.item_id}
                quality={activeItem.quality}
                size={46}
                alt={
                  language === "es"
                    ? activeItem.display_name_es
                    : activeItem.display_name_en
                }
              />
              <div>
                <h3 className="text-[17px] font-semibold tracking-tight text-[#FAFAFA]">
                  {language === "es"
                    ? activeItem.display_name_es
                    : activeItem.display_name_en}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[#8E8E93]">
                  <span className="code-mono">{activeItem.item_id}</span>
                  <span>·</span>
                  <span>{qualityLabel(activeItem.quality, language)}</span>
                  <span>·</span>
                  <span>{serverLabel(response!.server, language)}</span>
                </div>
              </div>
            </div>

            {isRateLimited && (
              <span className="tabular-nums inline-flex items-center gap-1.5 rounded-md border border-[#F87171]/30 bg-[#F87171]/10 px-2.5 py-1 text-[12px] font-medium text-[#F87171]">
                <Clock className="h-3.5 w-3.5" />
                <span>
                  {t.rateLimitedPill}
                  {response && response.cooldown_secs > 0
                    ? ` (${response.cooldown_secs}s)`
                    : ""}
                </span>
              </span>
            )}
          </Panel>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard
              label={t.cheapestSell}
              value={
                activeItem.cheapest_sell_price > 0
                  ? formatSilver(activeItem.cheapest_sell_price, language)
                  : "—"
              }
              sub={activeItem.cheapest_sell_city ?? "—"}
              tone="gold"
            />
            <KpiCard
              label={t.bestBuyOrder}
              value={
                activeItem.highest_buy_price > 0
                  ? formatSilver(activeItem.highest_buy_price, language)
                  : "—"
              }
              sub={activeItem.highest_buy_city ?? "—"}
              tone="gold"
            />
            <KpiCard
              label={t.blackMarket}
              value={
                activeItem.black_market_buy_price > 0
                  ? formatSilver(activeItem.black_market_buy_price, language)
                  : "—"
              }
              sub={language === "es" ? "Compra máx." : "Buy Max"}
              tone="gold"
            />
            <KpiCard
              label={t.arbitrageEst}
              value={
                activeItem.arbitrage_profit_silver > 0
                  ? `+${formatSilver(activeItem.arbitrage_profit_silver, language)}`
                  : "—"
              }
              sub={
                activeItem.cheapest_sell_price > 0 &&
                activeItem.arbitrage_profit_silver > 0
                  ? `+${((activeItem.arbitrage_profit_silver / activeItem.cheapest_sell_price) * 100).toFixed(1)}%`
                  : "—"
              }
              tone={
                activeItem.arbitrage_profit_silver > 0 ? "emerald" : "neutral"
              }
            />
          </div>

          {/* Quotes Table + Optional Compact Price History Table */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Panel
              className={`p-5 ${
                historyRows.length > 0 ? "lg:col-span-8" : "lg:col-span-12"
              }`}
            >
              <div className="mb-3.5 flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                  {language === "es"
                    ? "Cotizaciones por ciudad"
                    : "Quotes by city"}
                </h3>
                <span className="text-[12px] text-[#8E8E93]">
                  {language === "es" ? "Silver (UTC)" : "Silver (UTC)"}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-white/[0.07] text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                      <th className="py-2.5 pr-4">
                        {language === "es" ? "Ciudad" : "City"}
                      </th>
                      <th className="py-2.5 pr-4 text-right">
                        {language === "es" ? "Venta mín." : "Sell Min"}
                      </th>
                      <th className="py-2.5 pr-4 text-right">
                        {language === "es" ? "Compra máx." : "Buy Max"}
                      </th>
                      <th className="py-2.5 text-right">
                        {language === "es" ? "Actualizado" : "Updated"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {activeItem.quotes.map((q) => {
                      const isBestSell =
                        q.sell_price_min > 0 &&
                        q.city === activeItem.cheapest_sell_city;
                      const isBM = q.city === "Black Market";
                      return (
                        <tr
                          key={q.city}
                          className="transition-colors hover:bg-[#17171A]"
                        >
                          <td className="py-2.5 pr-4 font-medium text-[#FAFAFA]">
                            {q.city}
                          </td>
                          <td
                            className={`tabular-nums py-2.5 pr-4 text-right ${
                              isBestSell
                                ? "font-semibold text-[#34D399]"
                                : "text-[#FAFAFA]"
                            }`}
                          >
                            {q.sell_price_min > 0
                              ? formatSilver(q.sell_price_min, language)
                              : "—"}
                          </td>
                          <td
                            className={`tabular-nums py-2.5 pr-4 text-right ${
                              isBM && q.buy_price_max > 0
                                ? "font-semibold text-[#E2B866]"
                                : "text-[#FAFAFA]"
                            }`}
                          >
                            {q.buy_price_max > 0
                              ? formatSilver(q.buy_price_max, language)
                              : "—"}
                          </td>
                          <td className="tabular-nums py-2.5 text-right text-[12px] text-[#8E8E93]">
                            {q.sell_price_min_date &&
                            !q.sell_price_min_date.startsWith("0001")
                              ? q.sell_price_min_date
                                  .replace("T", " ")
                                  .slice(5, 16)
                              : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>

            {historyRows.length > 0 && (
              <Panel className="p-5 lg:col-span-4">
                <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                    {language === "es" ? "Histórico" : "History"}
                  </h3>
                  <div className="flex items-center gap-1.5">
                    {historyData && historyData.series.length > 0 && (
                      <select
                        value={historyCity}
                        onChange={(e) => setHistoryCity(e.target.value)}
                        className="wl-input rounded-md px-2 py-1 text-[11.5px]"
                      >
                        <option value="avg">
                          {language === "es" ? "Media" : "Avg"}
                        </option>
                        {historyData.series.map((s) => (
                          <option key={s.city} value={s.city}>
                            {s.city}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="flex rounded-md border border-white/[0.07] bg-[#08080A] p-0.5">
                      {([7, 30] as const).map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setHistoryDays(d)}
                          className={`tabular-nums rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                            historyDays === d
                              ? "bg-[#FAFAFA] text-[#08080A]"
                              : "text-[#8E8E93] hover:text-[#FAFAFA]"
                          }`}
                        >
                          {d}D
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-white/[0.06]">
                  {historyRows.map((row) => (
                    <div
                      key={row.date}
                      className="flex items-center justify-between py-2 text-[12.5px]"
                    >
                      <span className="tabular-nums text-[#8E8E93]">
                        {row.date}
                      </span>
                      <div className="tabular-nums flex items-center gap-3">
                        <span className="text-[11.5px] text-[#8E8E93]">
                          ×{row.item_count}
                        </span>
                        <span className="font-semibold text-[#E2B866]">
                          {formatSilver(row.avg_price, language)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </Panel>
            )}
          </div>
        </div>
      ) : (
        <Panel className="flex items-center justify-center py-10 text-[13.5px] text-[#8E8E93]">
          <RefreshCw className="mr-2 h-4 w-4 animate-spin text-[#FAFAFA]" />
          {language === "es"
            ? "Consultando precios..."
            : "Fetching market prices..."}
        </Panel>
      )}
        </>
      )}
    </div>
  );
}
