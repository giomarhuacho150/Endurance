import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Database as CacheIcon,
  Plus,
  RefreshCw,
  Search,
  TrendingUp,
  Wifi,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import {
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
  const [knownNames, setKnownNames] = useState<
    Record<string, { en: string; es: string }>
  >({});
  const [forceRefresh, setForceRefresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<MarketQueryResponse | null>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setServer(defaultServer);
  }, [defaultServer]);

  // Ensure the full ES/EN ao-bin-dumps catalog is downloaded and cached locally.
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

  // Refresh autocomplete suggestions when query, tier filter, or catalog count changes.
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

  // Close autocomplete dropdown on outside click.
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

  const fetchPrices = useCallback(
    async (overrideIds?: string[]) => {
      const targetIds = overrideIds ?? selectedIds;
      if (targetIds.length === 0) {
        setResponse(null);
        return;
      }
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
      } catch (err) {
        onNotify(String(err));
      } finally {
        setLoading(false);
      }
    },
    [selectedIds, server, quality, forceRefresh, onNotify],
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
    setSearchQuery("");
    setDropdownOpen(false);
    void fetchPrices(nextIds);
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
        if (selectedIds.length > 0) {
          void fetchPrices();
        }
        return;
      }
      const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
      if (chosen) {
        selectAndQueryItem(chosen);
        return;
      }
      // Allow pressing Enter on a valid raw Albion Item ID directly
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
    setSelectedIds((prev) => prev.filter((item) => item !== id));
    setResponse((prev) => {
      if (!prev) return null;
      const remaining = prev.items.filter((item) => item.item_id !== id);
      return remaining.length > 0 ? { ...prev, items: remaining } : null;
    });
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
    if (known) {
      return language === "es" ? known.es : known.en;
    }
    return id;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-100">
            {t.marketTitle}
          </h2>
          <p className="mt-1 text-sm text-zinc-400">{t.marketSubtitle}</p>
        </div>

        {/* Catalog Status Badge */}
        <div className="flex items-center gap-2">
          {catalogStatus && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-400">
              <BookOpen className="h-3.5 w-3.5 text-amber-400" />
              <span>
                {formatSilver(catalogStatus.total_items, language)}{" "}
                {language === "es" ? "objetos" : "items"}
              </span>
              {catalogStatus.source === "fallback" && (
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                  {language === "es" ? "Offline" : "Offline"}
                </span>
              )}
            </span>
          )}
          <button
            type="button"
            disabled={catalogSyncing}
            onClick={handleRefreshCatalog}
            title={
              language === "es"
                ? "Actualizar catálogo completo ES/EN"
                : "Refresh full ES/EN item catalog"
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${catalogSyncing ? "animate-spin" : ""}`}
            />
            <span className="hidden sm:inline">
              {language === "es" ? "Catálogo" : "Catalog"}
            </span>
          </button>
        </div>
      </div>

      {/* Controls */}
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* Autocomplete Search Input */}
          <div ref={searchBoxRef} className="relative lg:col-span-4">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
            <input
              value={searchQuery}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setDropdownOpen(true);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder={t.searchItemPlaceholder}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-8 pl-9 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none"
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
                <X className="h-4 w-4" />
              </button>
            )}

            {/* Autocomplete Popover */}
            {dropdownOpen && searchQuery.trim().length > 0 && (
              <div className="absolute right-0 left-0 z-30 mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-zinc-700/90 bg-zinc-950/98 p-1 shadow-2xl backdrop-blur">
                {catalogMatches.length === 0 ? (
                  <div className="px-3 py-3 text-xs text-zinc-500">
                    {language === "es"
                      ? "Sin coincidencias en el catálogo. Puedes pulsar Enter con un Item ID exacto (ej. T8_BAG)."
                      : "No catalog matches. Press Enter with an exact Item ID (e.g. T8_BAG)."}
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
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                          active
                            ? "bg-amber-500/15 text-amber-100"
                            : "text-zinc-200 hover:bg-zinc-900"
                        }`}
                      >
                        <AlbionItemIcon
                          itemId={previewId}
                          quality={quality}
                          size={34}
                          alt={primary}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium">
                              {primary}
                            </span>
                            {enchantment > 0 && !item.item_id.includes("@") && (
                              <span className="rounded bg-amber-500/20 px-1 text-[10px] font-semibold text-amber-300">
                                .{enchantment}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 truncate text-[10px] text-zinc-500">
                            {secondary !== primary && (
                              <span className="truncate">{secondary}</span>
                            )}
                            <span className="font-mono text-zinc-600">
                              {item.item_id}
                            </span>
                          </div>
                        </div>
                        {item.tier > 0 && (
                          <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-300">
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

          {/* Server */}
          <div className="lg:col-span-2">
            <select
              value={server}
              onChange={(e) => setServer(e.target.value as AlbionServer)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            >
              {SERVERS.map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>
          </div>

          {/* Tier Filter */}
          <div className="flex items-center gap-1.5 lg:col-span-2">
            <label className="text-xs text-zinc-400">{t.tierLabel}</label>
            <select
              value={tierFilter ?? "all"}
              onChange={(e) =>
                setTierFilter(
                  e.target.value === "all" ? null : Number(e.target.value),
                )
              }
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 text-sm text-zinc-100"
            >
              <option value="all">{t.tierAll}</option>
              {TIERS.map((tier) => (
                <option key={tier} value={tier}>
                  T{tier}
                </option>
              ))}
            </select>
          </div>

          {/* Enchantment */}
          <div className="flex items-center gap-1.5 lg:col-span-1">
            <label className="text-xs text-zinc-400">{t.enchantLabel}</label>
            <select
              value={enchantment}
              onChange={(e) => setEnchantment(Number(e.target.value))}
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 text-sm text-zinc-100"
            >
              {[0, 1, 2, 3, 4].map((lvl) => (
                <option key={lvl} value={lvl}>
                  .{lvl}
                </option>
              ))}
            </select>
          </div>

          {/* Localized Quality */}
          <div className="flex items-center gap-1.5 lg:col-span-3">
            <label className="text-xs text-zinc-400">{t.qualityLabel}</label>
            <select
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 text-sm text-zinc-100"
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q} - {qualityLabel(q, language)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quick Catalog Picks when search input is empty */}
        {!searchQuery.trim() && catalogMatches.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {catalogMatches.slice(0, 8).map((item) => {
              const previewId = formatWithEnchant(item.item_id);
              const label = language === "es" ? item.name_es : item.name_en;
              return (
                <button
                  key={item.item_id}
                  type="button"
                  onClick={() => selectAndQueryItem(item)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 py-1 pr-2.5 pl-1.5 text-xs text-zinc-300 transition hover:border-amber-500/50 hover:text-amber-200"
                >
                  <AlbionItemIcon
                    itemId={previewId}
                    quality={quality}
                    size={22}
                    alt={label}
                  />
                  <Plus className="h-3 w-3 text-amber-400" />
                  <span>{label}</span>
                  {item.tier > 0 && (
                    <span className="font-mono text-[10px] text-zinc-500">
                      T{item.tier}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Selected Items Queue + Fetch Button */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {selectedIds.length === 0 ? (
              <span className="text-xs text-zinc-500">
                {language === "es"
                  ? "Busca y selecciona un objeto para consultar precios."
                  : "Search and select an item to query prices."}
              </span>
            ) : (
              selectedIds.map((id) => (
                <span
                  key={id}
                  title={id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 py-0.5 pr-2 pl-1 text-xs text-amber-200"
                >
                  <AlbionItemIcon
                    itemId={id}
                    quality={quality}
                    size={20}
                    alt={chipLabel(id)}
                    className="rounded-full"
                  />
                  <span className="max-w-44 truncate">{chipLabel(id)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${id}`}
                    onClick={() => removeItemId(id)}
                    className="text-amber-400/70 transition hover:text-amber-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))
            )}
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={forceRefresh}
                onChange={(e) => setForceRefresh(e.target.checked)}
                className="rounded border-zinc-700 bg-zinc-900 accent-amber-500"
              />
              {t.forceRefresh}
            </label>
            <button
              type="button"
              disabled={loading || selectedIds.length === 0}
              onClick={() => void fetchPrices()}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              {t.fetchPricesBtn}
            </button>
          </div>
        </div>
      </section>

      {/* Results */}
      {response && response.items.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 text-xs text-zinc-400">
              {response.from_cache_only ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-300">
                  <CacheIcon className="h-3 w-3" />
                  {t.cacheMode}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-sky-300">
                  <Wifi className="h-3 w-3" />
                  {t.liveMode} ({response.fetched_live_count})
                </span>
              )}
              <span>{serverLabel(response.server, language)}</span>
            </div>
            {response.warning && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                {response.warning}
              </div>
            )}
          </div>

          {response.items.map((item) => {
            const title =
              language === "es" ? item.display_name_es : item.display_name_en;
            return (
              <div
                key={item.item_id}
                className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-3">
                    <AlbionItemIcon
                      itemId={item.item_id}
                      quality={item.quality}
                      size={48}
                      alt={title}
                    />
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-100">
                        {title}
                      </h3>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-zinc-500">
                        <span>{item.item_id}</span>
                        <span>·</span>
                        <span className="font-sans text-zinc-400">
                          {qualityLabel(item.quality, language)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                    <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5">
                      <div className="text-[10px] text-zinc-500">
                        {t.cheapestSell}
                      </div>
                      <div className="font-semibold text-emerald-300">
                        {item.cheapest_sell_price > 0
                          ? `${formatSilver(item.cheapest_sell_price, language)} (${item.cheapest_sell_city})`
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5">
                      <div className="text-[10px] text-zinc-500">
                        {t.blackMarket}
                      </div>
                      <div className="font-semibold text-amber-300">
                        {item.black_market_buy_price > 0
                          ? formatSilver(item.black_market_buy_price, language)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5">
                      <div className="flex items-center gap-1 text-[10px] text-zinc-500">
                        <TrendingUp className="h-3 w-3 text-sky-400" />
                        {t.arbitrageEst}
                      </div>
                      <div className="font-semibold text-sky-300">
                        {item.arbitrage_profit_silver > 0
                          ? `+${formatSilver(item.arbitrage_profit_silver, language)}`
                          : "—"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeItemId(item.item_id)}
                      title={language === "es" ? "Quitar objeto" : "Remove item"}
                      className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-zinc-500 transition hover:border-rose-500/40 hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wider text-zinc-500">
                        <th className="py-2 pr-3">
                          {language === "es" ? "Ciudad" : "City"}
                        </th>
                        <th className="py-2 pr-3 text-right">Sell Min</th>
                        <th className="py-2 pr-3 text-right">Buy Max</th>
                        <th className="py-2 text-right">
                          {language === "es"
                            ? "Actualizado (UTC)"
                            : "Updated (UTC)"}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/60">
                      {item.quotes.map((q) => {
                        const isBestSell =
                          q.sell_price_min > 0 &&
                          q.city === item.cheapest_sell_city;
                        const isBM = q.city === "Black Market";
                        return (
                          <tr
                            key={q.city}
                            className={
                              isBM ? "bg-amber-500/5" : "hover:bg-zinc-800/30"
                            }
                          >
                            <td className="py-2 pr-3 font-medium text-zinc-200">
                              {q.city}
                            </td>
                            <td
                              className={`py-2 pr-3 text-right tabular-nums ${
                                isBestSell
                                  ? "font-semibold text-emerald-300"
                                  : "text-zinc-300"
                              }`}
                            >
                              {q.sell_price_min > 0
                                ? formatSilver(q.sell_price_min, language)
                                : "—"}
                            </td>
                            <td
                              className={`py-2 pr-3 text-right tabular-nums ${
                                isBM && q.buy_price_max > 0
                                  ? "font-semibold text-amber-300"
                                  : "text-zinc-300"
                              }`}
                            >
                              {q.buy_price_max > 0
                                ? formatSilver(q.buy_price_max, language)
                                : "—"}
                            </td>
                            <td className="py-2 text-right font-mono text-[11px] text-zinc-500">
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
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
