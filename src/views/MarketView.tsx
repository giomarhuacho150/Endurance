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
  Clock,
  Filter,
  Lock,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  TrendingUp,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { MarketplaceBoard } from "../components/MarketplaceBoard";
import { MetricBand, PageHeader, Panel, SubTabBar } from "../components/ui";
import {
  buildEnchantedItemId,
  isRawAlbionItemId,
  itemSupportsEnchantment,
  itemSupportsQuality,
  parseItemTier,
} from "../lib/albionItems";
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
  server: AlbionServer;
  playerName?: string | null;
  onNotify: (msg: string) => void;
}

type MarketSubTab = "search" | "marketplace";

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

const TIERS = [4, 5, 6, 7, 8] as const;
const QUALITIES = [1, 2, 3, 4, 5] as const;
const MAX_PINNED_ITEMS = 4;
const QUERY_DEBOUNCE_MS = 220;

const DEFAULT_FOCUSED_ITEM: FocusedItemRef = {
  baseId: "T8_2H_CLEAVER_HELL",
  nameEn: "Elder's Carving Sword",
  nameEs: "Espada tallada del anciano",
  supportsQuality: true,
  supportsEnchantment: true,
};

export function MarketView({
  language,
  server,
  playerName = null,
  onNotify,
}: MarketViewProps) {
  const t = TEXT[language];
  const [marketTab, setMarketTab] = useState<MarketSubTab>("search");
  const [searchQuery, setSearchQuery] = useState("");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [enchantment, setEnchantment] = useState<number>(0);
  const [quality, setQuality] = useState<number>(1);
  const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(
    null,
  );
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);
  const [highlightIdx, setHighlightIdx] = useState(0);

  const [focusedItem, setFocusedItem] = useState<FocusedItemRef | null>(
    DEFAULT_FOCUSED_ITEM,
  );
  const [pinnedItems, setPinnedItems] = useState<PinnedItem[]>([]);

  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<MarketQueryResponse | null>(null);
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(0);

  const [historyEnabled, setHistoryEnabled] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyDays, setHistoryDays] = useState<7 | 30>(7);
  const [historyCity, setHistoryCity] = useState<string>("avg");
  const [historyData, setHistoryData] = useState<MarketHistoryResponse | null>(
    null,
  );

  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchInputWrapRef = useRef<HTMLDivElement>(null);
  const dropdownPortalRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const autoRetriedKeyRef = useRef<string>("");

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
          setCatalogMatches(matches);
          setHighlightIdx(0);
        })
        .catch(() => {
          if (active) setCatalogMatches([]);
        });
    }, 80);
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

  const queryFocusedItem = useCallback(
    async (
      itemId: string,
      targetServer: AlbionServer,
      targetQuality: number,
      forceLive: boolean,
    ) => {
      if (!itemId) {
        setResponse(null);
        setHistoryData(null);
        setCooldownRemaining(0);
        return;
      }

      const seq = ++requestSeqRef.current;
      let servedFreshCache = false;

      // Phase 1: Always serve SQLite cache immediately so item switches never blank out.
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
            servedFreshCache = cachedItem.quotes.some(
              (q) => q.fetched_at > 0 && !q.is_stale,
            );
          }
        } catch {
          /* continue to live fetch */
        }
      }

      // Phase 2: Fetch live prices ONLY when forced or SQLite cache is absent/stale.
      // Never fire /history simultaneously with /prices to prevent premature 429 bursts.
      if (forceLive || !servedFreshCache) {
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
          if (seq === requestSeqRef.current) onNotify(String(err));
        } finally {
          if (seq === requestSeqRef.current) setLoading(false);
        }
      }
    },
    [onNotify],
  );

  const loadItemHistory = useCallback(
    async (
      itemId: string,
      targetServer: AlbionServer,
      targetQuality: number,
      days: 7 | 30,
    ) => {
      if (!itemId) return;
      const seq = ++historySeqRef.current;
      setHistoryLoading(true);
      try {
        const hist = await api.fetchMarketHistory({
          server: targetServer,
          item_id: itemId,
          locations: [],
          quality: targetQuality,
          days,
        });
        if (seq !== historySeqRef.current) return;
        setHistoryData(hist);
        setHistoryCity("avg");
      } catch {
        if (seq === historySeqRef.current) setHistoryData(null);
      } finally {
        if (seq === historySeqRef.current) setHistoryLoading(false);
      }
    },
    [],
  );

  // Prices query effect (debounced, cache-first, no simultaneous history burst)
  useEffect(() => {
    if (!effectiveItemId) return;
    setHistoryData(null);
    autoRetriedKeyRef.current = "";
    const timer = setTimeout(() => {
      void queryFocusedItem(effectiveItemId, server, effectiveQuality, false);
    }, QUERY_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [effectiveItemId, server, effectiveQuality, queryFocusedItem]);

  // Lazy history fetch ONLY when the user explicitly enabled/requested the trend panel
  useEffect(() => {
    if (!historyEnabled || !effectiveItemId || loading) return;
    const timer = setTimeout(() => {
      void loadItemHistory(
        effectiveItemId,
        server,
        effectiveQuality,
        historyDays,
      );
    }, 350);
    return () => clearTimeout(timer);
  }, [
    historyEnabled,
    effectiveItemId,
    server,
    effectiveQuality,
    historyDays,
    loading,
    loadItemHistory,
  ]);

  // Short graceful countdown & single automatic retry when AODP actually returned HTTP 429
  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const timer = setTimeout(() => {
      setCooldownRemaining((prev) => {
        const next = Math.max(0, prev - 1);
        if (next === 0 && effectiveItemId) {
          const retryKey = `${server}|${effectiveItemId}|${effectiveQuality}`;
          if (autoRetriedKeyRef.current !== retryKey) {
            autoRetriedKeyRef.current = retryKey;
            void queryFocusedItem(
              effectiveItemId,
              server,
              effectiveQuality,
              false,
            );
          }
        }
        return next;
      });
    }, 1_000);
    return () => clearTimeout(timer);
  }, [
    cooldownRemaining,
    effectiveItemId,
    server,
    effectiveQuality,
    queryFocusedItem,
  ]);

  function selectCatalogItem(item: CatalogItem) {
    const supportsQ =
      item.supports_quality !== false && itemSupportsQuality(item.item_id);
    const supportsEnch =
      item.supports_enchantment !== false &&
      itemSupportsEnchantment(item.item_id);
    setFocusedItem({
      baseId: item.item_id,
      nameEn: item.name_en,
      nameEs: item.name_es,
      supportsQuality: supportsQ,
      supportsEnchantment: supportsEnch,
    });
    if (
      !supportsEnch ||
      item.item_id.includes("@") ||
      item.item_id.includes("_LEVEL")
    ) {
      setEnchantment(0);
    }
    if (!supportsQ) {
      setQuality(1);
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
            false,
          );
        }
        return;
      }
      const chosen = catalogMatches[highlightIdx] ?? catalogMatches[0];
      if (chosen) {
        selectCatalogItem(chosen);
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
      effectiveEnchantment > 0 && !focusedItem.baseId.includes("@")
        ? ` .${effectiveEnchantment}`
        : "";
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
    if (!pinned.supportsQuality) {
      setQuality(1);
    }
  }

  function removePinnedItem(itemId: string) {
    setPinnedItems((prev) => prev.filter((p) => p.itemId !== itemId));
  }

  const activeItem = useMemo(() => {
    if (!response || response.items.length === 0) return null;
    return (
      response.items.find((i) => i.item_id === effectiveItemId) ??
      response.items[0]
    );
  }, [response, effectiveItemId]);

  const activeDisplayName = useMemo(() => {
    if (activeItem && activeItem.item_id === effectiveItemId) {
      const fromResponse =
        language === "es"
          ? activeItem.display_name_es
          : activeItem.display_name_en;
      if (fromResponse && !isRawAlbionItemId(fromResponse)) {
        return fromResponse;
      }
    }
    if (focusedItem) {
      const baseName =
        language === "es" ? focusedItem.nameEs : focusedItem.nameEn;
      if (effectiveEnchantment > 0 && !baseName.endsWith(`.${effectiveEnchantment}`)) {
        return `${baseName} .${effectiveEnchantment}`;
      }
      return baseName;
    }
    return activeItem
      ? language === "es"
        ? activeItem.display_name_es
        : activeItem.display_name_en
      : "";
  }, [activeItem, effectiveItemId, focusedItem, effectiveEnchantment, language]);

  const activeTier = useMemo(
    () => parseItemTier(effectiveItemId || activeItem?.item_id || ""),
    [effectiveItemId, activeItem],
  );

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

  const isPriceRateLimited = Boolean(response?.rate_limited);

  const autocompletePortal =
    showAutocomplete && dropdownRect
      ? createPortal(
          <div
            ref={dropdownPortalRef}
            style={{
              position: "fixed",
              top: dropdownRect.top,
              left: dropdownRect.left,
              width: dropdownRect.width,
            }}
            className="wl-modal-surface z-[90] max-h-80 overflow-y-auto rounded-xl p-1.5"
          >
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
                const itemEnchOk =
                  item.supports_enchantment !== false &&
                  itemSupportsEnchantment(item.item_id);
                const itemQualOk =
                  item.supports_quality !== false &&
                  itemSupportsQuality(item.item_id);
                const previewId = buildEnchantedItemId(
                  item.item_id,
                  itemEnchOk ? effectiveEnchantment : 0,
                );
                const primary = language === "es" ? item.name_es : item.name_en;
                const secondary =
                  language === "es" ? item.name_en : item.name_es;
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
                    onMouseDown={(e) => {
                      e.preventDefault();
                      selectCatalogItem(item);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "bg-[#1B1B20] text-[#FAFAFA]"
                        : "text-[#FAFAFA] hover:bg-[#17171A]"
                    }`}
                  >
                    <AlbionItemIcon
                      itemId={previewId}
                      quality={itemQualOk ? effectiveQuality : 1}
                      size={34}
                      alt={primary}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium">
                        {primary}
                      </div>
                      {showSecondary && (
                        <div className="mt-0.5 truncate text-[11.5px] text-[#8E8E93]">
                          {secondary}
                        </div>
                      )}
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
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="space-y-6">
      <PageHeader title={t.marketTitle} />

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
          {/* Search & Filters (server follows global Sidebar selector) */}
          <Panel className="space-y-4 p-5">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              <div ref={searchBoxRef} className="relative lg:col-span-6">
                <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                  {language === "es"
                    ? "Buscar objeto o recurso"
                    : "Search item or resource"}
                </label>
                <div ref={searchInputWrapRef} className="relative">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#8E8E93]" />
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
                {autocompletePortal}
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

              <div className="lg:col-span-2">
                <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-[#8E8E93]">
                  <span>{t.enchantLabel}</span>
                  {!supportsEnchantment && (
                    <Lock className="h-3 w-3 text-[#71717A]" />
                  )}
                </label>
                <select
                  value={effectiveEnchantment}
                  disabled={!supportsEnchantment}
                  onChange={(e) => setEnchantment(Number(e.target.value))}
                  className="wl-input tabular-nums w-full rounded-lg px-2.5 py-2 text-[13.5px]"
                  title={!supportsEnchantment ? t.enchantLockedNote : undefined}
                >
                  {supportsEnchantment ? (
                    [0, 1, 2, 3, 4].map((lvl) => (
                      <option key={lvl} value={lvl}>
                        .{lvl}
                      </option>
                    ))
                  ) : (
                    <option value={0}>.0</option>
                  )}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-[#8E8E93]">
                  <span>{t.qualityLabel}</span>
                  {!supportsQuality && (
                    <Lock className="h-3 w-3 text-[#71717A]" />
                  )}
                </label>
                <select
                  value={effectiveQuality}
                  disabled={!supportsQuality}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
                  title={!supportsQuality ? t.qualityFixedNote : undefined}
                >
                  {supportsQuality ? (
                    QUALITIES.map((q) => (
                      <option key={q} value={q}>
                        {q} · {qualityLabel(q, language)}
                      </option>
                    ))
                  ) : (
                    <option value={1}>{qualityLabel(1, language)}</option>
                  )}
                </select>
              </div>
            </div>

            {/* Actions Row (one clean refresh action) */}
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
                {!supportsEnchantment && focusedItem && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 text-[11.5px] text-[#8E8E93]">
                    <Lock className="h-3 w-3" />
                    {t.enchantLockedNote}
                  </span>
                )}
                {!supportsQuality && focusedItem && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 text-[11.5px] text-[#8E8E93]">
                    <Lock className="h-3 w-3" />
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
                  onClick={() => {
                    void queryFocusedItem(
                      effectiveItemId,
                      server,
                      effectiveQuality,
                      true,
                    );
                    if (historyEnabled) {
                      void loadItemHistory(
                        effectiveItemId,
                        server,
                        effectiveQuality,
                        historyDays,
                      );
                    }
                  }}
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
              <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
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
                          ? "border-white/[0.2] bg-white/[0.08] text-[#FAFAFA]"
                          : "border-white/[0.07] bg-white/[0.03] text-[#8E8E93] hover:text-[#FAFAFA]"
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
                        aria-label={`Unpin ${label}`}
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

          {/* Active Item Results (never blanks out while refreshing or on brief 429) */}
          {focusedItem && (
            <div className="space-y-5">
              {/* Item Header */}
              <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
                <div className="flex items-center gap-3.5">
                  <AlbionItemIcon
                    itemId={effectiveItemId || activeItem?.item_id || ""}
                    quality={effectiveQuality}
                    size={48}
                    alt={activeDisplayName}
                  />
                  <div>
                    <h3 className="text-[17px] font-semibold tracking-tight text-[#FAFAFA]">
                      {activeDisplayName}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[#98989F]">
                      {activeTier > 0 && (
                        <span className="tabular-nums rounded border border-white/[0.09] bg-white/[0.04] px-1.5 py-0.5 text-[11px] font-semibold text-[#FAFAFA]">
                          T{activeTier}
                          {supportsEnchantment && effectiveEnchantment > 0
                            ? `.${effectiveEnchantment}`
                            : ""}
                        </span>
                      )}
                      {supportsQuality && (
                        <>
                          <span>{qualityLabel(effectiveQuality, language)}</span>
                          <span>·</span>
                        </>
                      )}
                      <span>{serverLabel(server, language)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {loading && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-[#98989F]">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#E2B866]" />
                      <span>
                        {language === "es" ? "Actualizando..." : "Updating..."}
                      </span>
                    </span>
                  )}

                  {isPriceRateLimited && (
                    <span className="tabular-nums inline-flex items-center gap-1.5 rounded-lg border border-amber-400/25 bg-amber-400/10 px-2.5 py-1 text-[12px] font-medium text-amber-200">
                      <Clock className="h-3.5 w-3.5 text-[#E2B866]" />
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
                    onClick={() => setHistoryEnabled((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                      historyEnabled
                        ? "border-[#E2B866]/35 bg-[#E2B866]/12 text-[#E2B866]"
                        : "border-white/[0.09] bg-white/[0.04] text-[#D4D4D8] hover:border-white/[0.16] hover:text-[#FAFAFA]"
                    }`}
                  >
                    <TrendingUp className="h-3.5 w-3.5" />
                    <span>
                      {language === "es"
                        ? historyEnabled
                          ? "Ocultar histórico"
                          : "Ver histórico (7D / 30D)"
                        : historyEnabled
                          ? "Hide history"
                          : "View history (7D / 30D)"}
                    </span>
                  </button>
                </div>
              </Panel>

              {/* Unified Frosted Glass KPI Band (no individual bordered sub-cards) */}
              {activeItem && (
                <MetricBand
                  columns={4}
                  items={[
                    {
                      label: t.cheapestSell,
                      value:
                        activeItem.cheapest_sell_price > 0
                          ? formatSilver(
                              activeItem.cheapest_sell_price,
                              language,
                            )
                          : "—",
                      sub: activeItem.cheapest_sell_city ?? "—",
                      tone: "gold",
                    },
                    {
                      label: t.bestBuyOrder,
                      value:
                        activeItem.highest_buy_price > 0
                          ? formatSilver(
                              activeItem.highest_buy_price,
                              language,
                            )
                          : "—",
                      sub: activeItem.highest_buy_city ?? "—",
                      tone: "gold",
                    },
                    {
                      label: t.blackMarket,
                      value:
                        activeItem.black_market_buy_price > 0
                          ? formatSilver(
                              activeItem.black_market_buy_price,
                              language,
                            )
                          : "—",
                      sub: language === "es" ? "Compra máx." : "Buy Max",
                      tone: "gold",
                    },
                    {
                      label: t.arbitrageEst,
                      value:
                        activeItem.arbitrage_profit_silver > 0
                          ? `+${formatSilver(activeItem.arbitrage_profit_silver, language)}`
                          : "—",
                      sub:
                        activeItem.cheapest_sell_price > 0 &&
                        activeItem.arbitrage_profit_silver > 0
                          ? `+${((activeItem.arbitrage_profit_silver / activeItem.cheapest_sell_price) * 100).toFixed(1)}%`
                          : "—",
                      tone:
                        activeItem.arbitrage_profit_silver > 0
                          ? "emerald"
                          : "neutral",
                    },
                  ]}
                />
              )}

              {/* Quotes Table + Opt-in Compact Price History Table */}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                <Panel
                  className={`p-5 ${
                    historyEnabled ? "lg:col-span-8" : "lg:col-span-12"
                  }`}
                >
                  <div className="mb-3.5 flex items-center justify-between">
                    <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                      {language === "es"
                        ? "Cotizaciones por ciudad"
                        : "Quotes by city"}
                    </h3>
                    <span className="text-[12px] text-[#8E8E93]">
                      Silver (UTC)
                    </span>
                  </div>
                  {!activeItem ? (
                    <div className="flex items-center justify-center py-8 text-[13px] text-[#8E8E93]">
                      <RefreshCw className="mr-2 h-4 w-4 animate-spin text-[#E2B866]" />
                      {language === "es"
                        ? "Consultando cotizaciones..."
                        : "Fetching city quotes..."}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[13px]">
                        <thead>
                          <tr className="border-b border-white/[0.06] text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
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
                                className="transition-colors hover:bg-white/[0.03]"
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
                  )}
                </Panel>

                {historyEnabled && (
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
                        <div className="flex rounded-md border border-white/[0.07] bg-white/[0.04] p-0.5">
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

                    {historyLoading ? (
                      <div className="flex items-center justify-center py-8 text-[12.5px] text-[#8E8E93]">
                        <RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin text-[#E2B866]" />
                        {language === "es"
                          ? "Cargando tendencia..."
                          : "Loading trend..."}
                      </div>
                    ) : historyRows.length === 0 ? (
                      <div className="space-y-2.5 py-6 text-center text-[12.5px] text-[#8E8E93]">
                        <p>
                          {historyData?.rate_limited
                            ? language === "es"
                              ? "Demasiadas consultas recientes. Espera unos segundos."
                              : "Brief pause on history requests. Wait a few seconds."
                            : language === "es"
                              ? "Sin datos históricos recientes para este objeto."
                              : "No recent historical records for this item."}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            void loadItemHistory(
                              effectiveItemId,
                              server,
                              effectiveQuality,
                              historyDays,
                            )
                          }
                          className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-[12px]"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>
                            {language === "es" ? "Reintentar" : "Retry"}
                          </span>
                        </button>
                      </div>
                    ) : (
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
                    )}
                  </Panel>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
