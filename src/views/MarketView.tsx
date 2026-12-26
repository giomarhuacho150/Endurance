import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Database as CacheIcon,
  Plus,
  RefreshCw,
  Search,
  Wifi,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import {
  CHART_COLORS,
  ChartCard,
  DarkChartTooltip,
  EmptyChartState,
  KpiCard,
  PageHeader,
  Panel,
} from "../components/ui";
import {
  formatCompactSilver,
  formatSilver,
  qualityLabel,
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
} from "../types/whiteledger";

interface MarketViewProps {
  language: Language;
  defaultServer: AlbionServer;
  onNotify: (msg: string) => void;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];
const TIERS = [4, 5, 6, 7, 8] as const;
const QUALITIES = [1, 2, 3, 4, 5] as const;

export function MarketView({
  language,
  defaultServer,
  onNotify,
}: MarketViewProps) {
  const t = TEXT[language];
  const [server, setServer] = useState<AlbionServer>(defaultServer);
  const [searchQuery, setSearchQuery] = useState("");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [enchantment, setEnchantment] = useState<number>(0);
  const [quality, setQuality] = useState<number>(1);
  const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null);
  const [catalogSyncing, setCatalogSyncing] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([
    "T8_2H_CLEAVER_HELL",
    "T8_BAG",
    "T8_CAPEITEM_FW_MARTLOCK",
  ]);
  const [focusedItemId, setFocusedItemId] = useState<string>("T8_2H_CLEAVER_HELL");
  const [knownNames, setKnownNames] = useState<
    Record<string, { en: string; es: string }>
  >({});
  const [forceRefresh, setForceRefresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<MarketQueryResponse | null>(null);

  // History chart state
  const [historyDays, setHistoryDays] = useState<7 | 30>(7);
  const [historyCity, setHistoryCity] = useState<string>("avg");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyData, setHistoryData] = useState<MarketHistoryResponse | null>(
    null,
  );

  const searchBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setServer(defaultServer);
  }, [defaultServer]);

  // Ensure the full ES/EN catalog is cached locally.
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

  // Autocomplete search
  useEffect(() => {
    let active = true;
    api
      .searchMarketCatalog(searchQuery, tierFilter, 12)
      .then((matches) => {
        if (!active) return;
        setCatalogMatches(matches);
        setHighlightIdx(0);
        if (matches.length > 0) {
          setKnownNames((prev) => {
            const next = { ...prev };
            for (const m of matches) {
              next[m.item_id] = { en: m.name_en, es: m.name_es };
            }
            return next;
          });
        }
      })
      .catch(() => {
        if (active) setCatalogMatches([]);
      });
    return () => {
      active = false;
    };
  }, [searchQuery, tierFilter, catalogStatus?.total_items]);

  // Close dropdown on outside click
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

  const fetchHistory = useCallback(
    async (itemId: string, days: 7 | 30) => {
      if (!itemId) {
        setHistoryData(null);
        return;
      }
      setHistoryLoading(true);
      try {
        const res = await api.fetchMarketHistory({
          server,
          item_id: itemId,
          locations: [],
          quality,
          days,
        });
        setHistoryData(res);
        setHistoryCity("avg");
      } catch {
        setHistoryData(null);
      } finally {
        setHistoryLoading(false);
      }
    },
    [server, quality],
  );

  const fetchPrices = useCallback(
    async (overrideIds?: string[], focusOverride?: string) => {
      const targetIds = overrideIds ?? selectedIds;
      if (targetIds.length === 0) {
        setResponse(null);
        setHistoryData(null);
        return;
      }
      const nextFocus =
        focusOverride ??
        (targetIds.includes(focusedItemId) ? focusedItemId : targetIds[0]);
      setFocusedItemId(nextFocus);
      setLoading(true);
      try {
        const data = await api.fetchMarketPrices({
          server,
          item_ids: targetIds,
          locations: [],
          quality,
          force_refresh: forceRefresh,
        });
        setResponse(data);
        setKnownNames((prev) => {
          const next = { ...prev };
          for (const item of data.items) {
            next[item.item_id] = {
              en: item.display_name_en,
              es: item.display_name_es,
            };
          }
          return next;
        });
        void fetchHistory(nextFocus, historyDays);
      } catch (err) {
        onNotify(String(err));
      } finally {
        setLoading(false);
      }
    },
    [
      selectedIds,
      focusedItemId,
      server,
      quality,
      forceRefresh,
      historyDays,
      fetchHistory,
      onNotify,
    ],
  );

  function formatWithEnchant(baseId: string): string {
    const clean = baseId.trim().toUpperCase();
    if (!clean) return "";
    return enchantment > 0 && !clean.includes("@")
      ? `${clean}@${enchantment}`
      : clean;
  }

  function selectAndQueryItem(item: CatalogItem) {
    const finalId = formatWithEnchant(item.item_id);
    if (!finalId) return;

    const enchSuffix =
      enchantment > 0 && !item.item_id.includes("@") ? ` .${enchantment}` : "";
    setKnownNames((prev) => ({
      ...prev,
      [finalId]: {
        en: `${item.name_en}${enchSuffix}`,
        es: `${item.name_es}${enchSuffix}`,
      },
    }));

    const nextIds = selectedIds.includes(finalId)
      ? selectedIds
      : [...selectedIds, finalId];
    setSelectedIds(nextIds);
    setFocusedItemId(finalId);
    setSearchQuery("");
    setDropdownOpen(false);
    void fetchPrices(nextIds, finalId);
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
        if (selectedIds.length > 0) void fetchPrices();
        return;
      }
      const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
      if (chosen) {
        selectAndQueryItem(chosen);
        return;
      }
      const rawUpper = trimmed.toUpperCase();
      if (/^T[1-8]_[A-Z0-9_]+(@[1-4])?$/.test(rawUpper)) {
        selectAndQueryItem({
          item_id: rawUpper,
          name_en: rawUpper,
          name_es: rawUpper,
          category: "Item",
          tier: Number(rawUpper[1]) || 0,
        });
      }
    }
  }

  function removeItemId(id: string) {
    const nextIds = selectedIds.filter((item) => item !== id);
    setSelectedIds(nextIds);
    setResponse((prev) => {
      if (!prev) return null;
      const remaining = prev.items.filter((item) => item.item_id !== id);
      return remaining.length > 0 ? { ...prev, items: remaining } : null;
    });
    if (focusedItemId === id) {
      const fallback = nextIds[0] ?? "";
      setFocusedItemId(fallback);
      if (fallback) void fetchHistory(fallback, historyDays);
      else setHistoryData(null);
    }
  }

  async function handleRefreshCatalog() {
    setCatalogSyncing(true);
    try {
      const st = await api.ensureMarketCatalog(true);
      setCatalogStatus(st);
      onNotify(
        st.warning ??
          (language === "es"
            ? `Catálogo actualizado: ${formatSilver(st.total_items, language)} objetos.`
            : `Catalog updated: ${formatSilver(st.total_items, language)} items.`),
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setCatalogSyncing(false);
    }
  }

  function chipLabel(id: string): string {
    const known = knownNames[id];
    if (known) return language === "es" ? known.es : known.en;
    return id;
  }

  const activeItem = useMemo(() => {
    if (!response || response.items.length === 0) return null;
    return (
      response.items.find((i) => i.item_id === focusedItemId) ??
      response.items[0]
    );
  }, [response, focusedItemId]);

  const cityComparisonData = useMemo(() => {
    if (!activeItem) return [];
    return activeItem.quotes
      .filter((q) => q.sell_price_min > 0 || q.buy_price_max > 0)
      .map((q) => ({
        city: q.city === "Fort Sterling" ? "Ft. Sterling" : q.city === "Black Market" ? "Black Mkt" : q.city,
        sell: q.sell_price_min,
        buy: q.buy_price_max,
      }));
  }, [activeItem]);

  const historyChartPoints = useMemo(() => {
    if (!historyData) return [];
    const pts =
      historyCity === "avg"
        ? historyData.aggregated
        : historyData.series.find((s) => s.city === historyCity)?.points ?? [];
    return pts.map((pt) => ({
      date: pt.timestamp.slice(5, 10),
      avg_price: pt.avg_price,
      item_count: pt.item_count,
    }));
  }, [historyData, historyCity]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.marketTitle}
        subtitle={t.marketSubtitle}
        actions={
          <>
            {catalogStatus && (
              <span className="num-mono inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111318] px-2.5 py-1.5 text-[11px] text-zinc-400">
                <BookOpen className="h-3.5 w-3.5 text-zinc-400" />
                <span>
                  {formatSilver(catalogStatus.total_items, language)}{" "}
                  {language === "es" ? "objetos" : "items"}
                </span>
              </span>
            )}
            <button
              type="button"
              disabled={catalogSyncing}
              onClick={() => void handleRefreshCatalog()}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#111318] px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${catalogSyncing ? "animate-spin" : ""}`}
              />
              <span>{language === "es" ? "Catálogo" : "Catalog"}</span>
            </button>
          </>
        }
      />

      {/* Search & Filter Controls */}
      <Panel className="space-y-3.5 p-4">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div ref={searchBoxRef} className="relative lg:col-span-4">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={searchQuery}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setDropdownOpen(true);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder={t.searchItemPlaceholder}
              className="wl-input w-full rounded-md py-2 pr-8 pl-9 text-xs placeholder:text-zinc-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setDropdownOpen(false);
                }}
                className="absolute top-2.5 right-2.5 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}

            {dropdownOpen && searchQuery.trim().length > 0 && (
              <div className="absolute right-0 left-0 z-30 mt-1.5 max-h-80 overflow-y-auto rounded-lg border border-white/[0.12] bg-[#0D0F14] p-1 shadow-2xl">
                {catalogMatches.length === 0 ? (
                  <div className="px-3 py-3 text-xs text-zinc-500">
                    {language === "es"
                      ? "Sin coincidencias. Pulsa Enter con un código exacto (ej. T8_BAG)."
                      : "No matches. Press Enter with an exact item code (e.g. T8_BAG)."}
                  </div>
                ) : (
                  catalogMatches.map((item, idx) => {
                    const previewId = formatWithEnchant(item.item_id);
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
                          selectAndQueryItem(item);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors ${
                          active
                            ? "bg-white/[0.08] text-zinc-100"
                            : "text-zinc-300 hover:bg-white/[0.04]"
                        }`}
                      >
                        <AlbionItemIcon
                          itemId={previewId}
                          quality={quality}
                          size={32}
                          alt={primary}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium">
                              {primary}
                            </span>
                            {enchantment > 0 && !item.item_id.includes("@") && (
                              <span className="num-mono rounded border border-white/[0.1] bg-[#111318] px-1 text-[10px] text-zinc-300">
                                .{enchantment}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 truncate text-[10px] text-zinc-500">
                            {secondary !== primary && (
                              <span className="truncate">{secondary}</span>
                            )}
                            <span className="num-mono text-zinc-600">
                              {item.item_id}
                            </span>
                          </div>
                        </div>
                        {item.tier > 0 && (
                          <span className="num-mono shrink-0 rounded border border-white/[0.08] bg-[#111318] px-1.5 py-0.5 text-[10px] text-zinc-300">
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
            <select
              value={server}
              onChange={(e) => setServer(e.target.value as AlbionServer)}
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            >
              {SERVERS.map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 lg:col-span-2">
            <label className="text-[11px] text-zinc-500">{t.tierLabel}</label>
            <select
              value={tierFilter ?? "all"}
              onChange={(e) =>
                setTierFilter(
                  e.target.value === "all" ? null : Number(e.target.value),
                )
              }
              className="wl-input flex-1 rounded-md px-2 py-2 text-xs"
            >
              <option value="all">{t.tierAll}</option>
              {TIERS.map((tier) => (
                <option key={tier} value={tier}>
                  T{tier}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 lg:col-span-1">
            <label className="text-[11px] text-zinc-500">
              {t.enchantLabel}
            </label>
            <select
              value={enchantment}
              onChange={(e) => setEnchantment(Number(e.target.value))}
              className="wl-input num-mono flex-1 rounded-md px-2 py-2 text-xs"
            >
              {[0, 1, 2, 3, 4].map((lvl) => (
                <option key={lvl} value={lvl}>
                  .{lvl}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 lg:col-span-3">
            <label className="text-[11px] text-zinc-500">
              {t.qualityLabel}
            </label>
            <select
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="wl-input flex-1 rounded-md px-2 py-2 text-xs"
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q} - {qualityLabel(q, language)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quick Catalog Suggestions */}
        {!searchQuery.trim() && catalogMatches.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {catalogMatches.slice(0, 7).map((item) => {
              const previewId = formatWithEnchant(item.item_id);
              const label = language === "es" ? item.name_es : item.name_en;
              return (
                <button
                  key={item.item_id}
                  type="button"
                  onClick={() => selectAndQueryItem(item)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-[#090A0D] py-1 pr-2.5 pl-1.5 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.16] hover:text-zinc-100"
                >
                  <AlbionItemIcon
                    itemId={previewId}
                    quality={quality}
                    size={20}
                    alt={label}
                  />
                  <Plus className="h-3 w-3 text-zinc-500" />
                  <span>{label}</span>
                  {item.tier > 0 && (
                    <span className="num-mono text-[10px] text-zinc-500">
                      T{item.tier}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Selected Items + Fetch Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {selectedIds.length === 0 ? (
              <span className="text-xs text-zinc-500">
                {language === "es"
                  ? "Busca y selecciona un objeto para consultar precios."
                  : "Search and select an item to query prices."}
              </span>
            ) : (
              selectedIds.map((id) => {
                const isFocused = id === focusedItemId;
                return (
                  <div
                    key={id}
                    className={`inline-flex items-center gap-1.5 rounded-md border py-0.5 pr-1.5 pl-1 text-xs transition-colors ${
                      isFocused
                        ? "border-white/[0.22] bg-[#161922] text-zinc-100"
                        : "border-white/[0.08] bg-[#090A0D] text-zinc-400 hover:border-white/[0.16]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setFocusedItemId(id);
                        void fetchHistory(id, historyDays);
                      }}
                      className="inline-flex items-center gap-1.5"
                    >
                      <AlbionItemIcon
                        itemId={id}
                        quality={quality}
                        size={20}
                        alt={chipLabel(id)}
                      />
                      <span className="max-w-44 truncate">{chipLabel(id)}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${id}`}
                      onClick={() => removeItemId(id)}
                      className="text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={forceRefresh}
                onChange={(e) => setForceRefresh(e.target.checked)}
                className="rounded border-white/20 bg-[#090A0D] accent-zinc-200"
              />
              {t.forceRefresh}
            </label>
            <button
              type="button"
              disabled={loading || selectedIds.length === 0}
              onClick={() => void fetchPrices()}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-white disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              {t.fetchPricesBtn}
            </button>
          </div>
        </div>
      </Panel>

      {/* Active Item Comparison + Visualizations */}
      {response && activeItem && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <AlbionItemIcon
                itemId={activeItem.item_id}
                quality={activeItem.quality}
                size={38}
                alt={
                  language === "es"
                    ? activeItem.display_name_es
                    : activeItem.display_name_en
                }
              />
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    {language === "es"
                      ? activeItem.display_name_es
                      : activeItem.display_name_en}
                  </h3>
                  {response.from_cache_only ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[#10B981]/30 bg-[#10B981]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#10B981]">
                      <CacheIcon className="h-2.5 w-2.5" />
                      {t.cacheMode}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-white/[0.12] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                      <Wifi className="h-2.5 w-2.5" />
                      {t.liveMode} ({response.fetched_live_count})
                    </span>
                  )}
                </div>
                <div className="num-mono mt-0.5 text-[11px] text-zinc-500">
                  {activeItem.item_id} · {qualityLabel(activeItem.quality, language)}{" "}
                  · {serverLabel(response.server, language)}
                </div>
              </div>
            </div>

            {response.warning && (
              <div className="rounded-md border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-1.5 text-xs text-[#F59E0B]">
                {response.warning}
              </div>
            )}
          </div>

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
              tone="emerald"
            />
            <KpiCard
              label={t.bestBuyOrder}
              value={
                activeItem.highest_buy_price > 0
                  ? formatSilver(activeItem.highest_buy_price, language)
                  : "—"
              }
              sub={activeItem.highest_buy_city ?? "—"}
            />
            <KpiCard
              label={t.blackMarket}
              value={
                activeItem.black_market_buy_price > 0
                  ? formatSilver(activeItem.black_market_buy_price, language)
                  : "—"
              }
              sub="Buy Max"
              tone="amber"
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

          {/* Visualizations: Multi-City Comparison + 7D/30D Price Trend */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <ChartCard
              title={t.chartCityComparison}
              subtitle={
                language === "es"
                  ? "Venta mín. (blanco) vs. Compra máx. (verde)"
                  : "Sell Min (neutral) vs. Buy Max (emerald)"
              }
              className="lg:col-span-6"
            >
              {cityComparisonData.length === 0 ? (
                <EmptyChartState
                  message={
                    language === "es"
                      ? "Sin cotizaciones activas en ciudades para este objeto."
                      : "No active city quotes available for this item."
                  }
                />
              ) : (
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={cityComparisonData}
                      margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke={CHART_COLORS.grid}
                      />
                      <XAxis
                        dataKey="city"
                        axisLine={false}
                        tickLine={false}
                        interval={0}
                        tick={{ fontSize: 10 }}
                      />
                      <YAxis
                        tickFormatter={formatCompactSilver}
                        axisLine={false}
                        tickLine={false}
                        width={48}
                      />
                      <Tooltip
                        cursor={{ fill: "rgba(255,255,255,0.03)" }}
                        content={
                          <DarkChartTooltip
                            valueFormatter={(v) =>
                              `${formatSilver(v, language)} silver`
                            }
                          />
                        }
                      />
                      <Bar
                        dataKey="sell"
                        name="Sell Min"
                        fill={CHART_COLORS.white}
                        radius={[3, 3, 0, 0]}
                        maxBarSize={18}
                      />
                      <Bar
                        dataKey="buy"
                        name="Buy Max"
                        fill={CHART_COLORS.emerald}
                        radius={[3, 3, 0, 0]}
                        maxBarSize={18}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </ChartCard>

            <ChartCard
              title={t.chartPriceHistory}
              subtitle={
                historyData?.warning ??
                (language === "es"
                  ? "Precio promedio diario (escala 24h)"
                  : "Daily average price (24h scale)")
              }
              right={
                <div className="flex items-center gap-1.5">
                  {historyData && historyData.series.length > 0 && (
                    <select
                      value={historyCity}
                      onChange={(e) => setHistoryCity(e.target.value)}
                      className="wl-input rounded px-2 py-1 text-[11px]"
                    >
                      <option value="avg">
                        {language === "es" ? "Promedio" : "Average"}
                      </option>
                      {historyData.series.map((s) => (
                        <option key={s.city} value={s.city}>
                          {s.city}
                        </option>
                      ))}
                    </select>
                  )}
                  <div className="flex rounded-md border border-white/[0.08] bg-[#090A0D] p-0.5">
                    {([7, 30] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setHistoryDays(d);
                          if (activeItem) void fetchHistory(activeItem.item_id, d);
                        }}
                        className={`num-mono rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                          historyDays === d
                            ? "bg-zinc-100 text-[#090A0D]"
                            : "text-zinc-500 hover:text-zinc-200"
                        }`}
                      >
                        {d}D
                      </button>
                    ))}
                  </div>
                </div>
              }
              className="lg:col-span-6"
            >
              {historyLoading ? (
                <div className="flex h-52 items-center justify-center text-xs text-zinc-500">
                  <RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin" />
                  {language === "es"
                    ? "Cargando historial..."
                    : "Loading history..."}
                </div>
              ) : historyChartPoints.length === 0 ? (
                <EmptyChartState message={t.historyNoData} />
              ) : (
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={historyChartPoints}
                      margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
                    >
                      <defs>
                        <linearGradient
                          id="wlHistoryFill"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="0%"
                            stopColor={CHART_COLORS.emerald}
                            stopOpacity={0.22}
                          />
                          <stop
                            offset="100%"
                            stopColor={CHART_COLORS.emerald}
                            stopOpacity={0}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke={CHART_COLORS.grid}
                      />
                      <XAxis
                        dataKey="date"
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 10 }}
                      />
                      <YAxis
                        tickFormatter={formatCompactSilver}
                        axisLine={false}
                        tickLine={false}
                        width={48}
                      />
                      <Tooltip
                        content={
                          <DarkChartTooltip
                            valueFormatter={(v) =>
                              `${formatSilver(v, language)} silver`
                            }
                          />
                        }
                      />
                      <Area
                        type="monotone"
                        dataKey="avg_price"
                        name={language === "es" ? "Precio medio" : "Avg price"}
                        stroke={CHART_COLORS.emerald}
                        strokeWidth={1.75}
                        fill="url(#wlHistoryFill)"
                        dot={false}
                        activeDot={{ r: 3.5, fill: CHART_COLORS.emerald }}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </ChartCard>
          </div>

          {/* Multi-City Quote Table */}
          <Panel className="p-4">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.07] text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-3">
                      {language === "es" ? "Ciudad" : "City"}
                    </th>
                    <th className="py-2 pr-3 text-right">Sell Min</th>
                    <th className="py-2 pr-3 text-right">Buy Max</th>
                    <th className="py-2 text-right">
                      {language === "es" ? "Actualizado (UTC)" : "Updated (UTC)"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {activeItem.quotes.map((q) => {
                    const isBestSell =
                      q.sell_price_min > 0 &&
                      q.city === activeItem.cheapest_sell_city;
                    const isBM = q.city === "Black Market";
                    return (
                      <tr
                        key={q.city}
                        className={
                          isBM
                            ? "bg-[#F59E0B]/[0.04]"
                            : "transition-colors hover:bg-white/[0.02]"
                        }
                      >
                        <td className="py-2.5 pr-3 font-medium text-zinc-200">
                          {q.city}
                        </td>
                        <td
                          className={`num-mono py-2.5 pr-3 text-right ${
                            isBestSell
                              ? "font-semibold text-[#10B981]"
                              : "text-zinc-300"
                          }`}
                        >
                          {q.sell_price_min > 0
                            ? formatSilver(q.sell_price_min, language)
                            : "—"}
                        </td>
                        <td
                          className={`num-mono py-2.5 pr-3 text-right ${
                            isBM && q.buy_price_max > 0
                              ? "font-semibold text-[#F59E0B]"
                              : "text-zinc-300"
                          }`}
                        >
                          {q.buy_price_max > 0
                            ? formatSilver(q.buy_price_max, language)
                            : "—"}
                        </td>
                        <td className="num-mono py-2.5 text-right text-[11px] text-zinc-500">
                          {q.sell_price_min_date &&
                          !q.sell_price_min_date.startsWith("0001")
                            ? q.sell_price_min_date
                                .replace("T", " ")
                                .slice(0, 16)
                            : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
