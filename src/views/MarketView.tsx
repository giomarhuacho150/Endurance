import { useEffect, useState } from "react";
import {
  Database as CacheIcon,
  Plus,
  RefreshCw,
  Search,
  TrendingUp,
  Wifi,
  X,
} from "lucide-react";
import { formatSilver, serverLabel, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  CatalogItem,
  Language,
  MarketQueryResponse,
} from "../types/whiteledger";

interface MarketViewProps {
  language: Language;
  defaultServer: AlbionServer;
  onNotify: (msg: string) => void;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];

export function MarketView({
  language,
  defaultServer,
  onNotify,
}: MarketViewProps) {
  const t = TEXT[language];
  const [server, setServer] = useState<AlbionServer>(defaultServer);
  const [searchQuery, setSearchQuery] = useState("");
  const [catalogMatches, setCatalogMatches] = useState<CatalogItem[]>([]);
  const [enchantment, setEnchantment] = useState<number>(0);
  const [quality, setQuality] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([
    "T8_2H_CLEAVER_HELL",
    "T8_BAG",
    "T8_CAPEITEM_FW_MARTLOCK",
  ]);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<MarketQueryResponse | null>(null);

  useEffect(() => {
    setServer(defaultServer);
  }, [defaultServer]);

  useEffect(() => {
    api
      .searchMarketCatalog(searchQuery, 12)
      .then(setCatalogMatches)
      .catch(() => setCatalogMatches([]));
  }, [searchQuery]);

  function addItemId(baseId: string) {
    const clean = baseId.trim().toUpperCase();
    if (!clean) return;
    const finalId =
      enchantment > 0 && !clean.includes("@")
        ? `${clean}@${enchantment}`
        : clean;
    setSelectedIds((prev) =>
      prev.includes(finalId) ? prev : [...prev, finalId],
    );
  }

  function removeItemId(id: string) {
    setSelectedIds((prev) => prev.filter((item) => item !== id));
  }

  async function fetchPrices() {
    if (selectedIds.length === 0) return;
    setLoading(true);
    try {
      const data = await api.fetchMarketPrices({
        server,
        item_ids: selectedIds,
        locations: [],
        quality,
        force_refresh: forceRefresh,
      });
      setResponse(data);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-zinc-100">
          {t.marketTitle}
        </h2>
        <p className="mt-1 text-sm text-zinc-400">{t.marketSubtitle}</p>
      </div>

      {/* Controls */}
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="relative lg:col-span-5">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchItemPlaceholder}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-3 pl-9 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none"
            />
          </div>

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

          <div className="flex items-center gap-2 lg:col-span-2">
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

          <div className="flex items-center gap-2 lg:col-span-3">
            <label className="text-xs text-zinc-400">{t.qualityLabel}</label>
            <select
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 text-sm text-zinc-100"
            >
              <option value={1}>1 - Normal</option>
              <option value={2}>2 - Good</option>
              <option value={3}>3 - Outstanding</option>
              <option value={4}>4 - Excellent</option>
              <option value={5}>5 - Masterpiece</option>
            </select>
          </div>
        </div>

        {/* Quick Catalog Matches */}
        {catalogMatches.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {catalogMatches.slice(0, 8).map((item) => (
              <button
                key={item.item_id}
                type="button"
                onClick={() => addItemId(item.item_id)}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-amber-500/50 hover:text-amber-200"
              >
                <Plus className="h-3 w-3 text-amber-400" />
                <span>{language === "es" ? item.name_es : item.name_en}</span>
                <span className="font-mono text-[10px] text-zinc-500">
                  {item.item_id}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Selected Items Queue + Fetch Button */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {selectedIds.map((id) => (
              <span
                key={id}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-mono text-xs text-amber-200"
              >
                {id}
                <button
                  type="button"
                  onClick={() => removeItemId(id)}
                  className="text-amber-400/70 hover:text-amber-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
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
              onClick={fetchPrices}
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
      {response && (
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

          {response.items.map((item) => (
            <div
              key={item.item_id}
              className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">
                    {language === "es"
                      ? item.display_name_es
                      : item.display_name_en}
                  </h3>
                  <div className="font-mono text-[11px] text-zinc-500">
                    {item.item_id} · Q{item.quality}
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 text-xs tabular-nums">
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
                        {language === "es" ? "Actualizado (UTC)" : "Updated (UTC)"}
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
                              ? q.sell_price_min_date.replace("T", " ").slice(0, 16)
                              : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
