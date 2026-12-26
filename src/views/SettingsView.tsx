import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  Globe,
  Info,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { KpiCard, PageHeader, Panel } from "../components/ui";
import { formatSilver, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AppConfig,
  CacheStats,
  CatalogStatus,
  Language,
} from "../types/whiteledger";

interface SettingsViewProps {
  config: AppConfig;
  onChangeLanguage: (lang: Language) => void;
  onSaveConfig: (next: AppConfig) => Promise<void>;
  onNotify: (msg: string) => void;
}

const CACHE_DURATIONS = [
  { secs: 300, labelEs: "5 minutos", labelEn: "5 minutes" },
  { secs: 900, labelEs: "15 minutos", labelEn: "15 minutes" },
  { secs: 1800, labelEs: "30 minutos", labelEn: "30 minutes" },
  { secs: 3600, labelEs: "60 minutos", labelEn: "60 minutes" },
] as const;

export function SettingsView({
  config,
  onChangeLanguage,
  onSaveConfig,
  onNotify,
}: SettingsViewProps) {
  const language = config.language;
  const t = TEXT[language];
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null);
  const [clearing, setClearing] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  const loadStats = useCallback(async () => {
    try {
      const [stats, cat] = await Promise.all([
        api.getCacheStats(),
        api.getMarketCatalogStatus(),
      ]);
      setCacheStats(stats);
      setCatalogStatus(cat);
    } catch {
      /* ignore outside Tauri */
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  async function handleClearPriceCache() {
    setClearing(true);
    try {
      const removed = await api.clearPriceCache();
      await loadStats();
      onNotify(
        language === "es"
          ? `Caché de precios limpiada (${removed} registros eliminados).`
          : `Price cache cleared (${removed} entries removed).`,
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setClearing(false);
    }
  }

  async function handleRefreshCatalog() {
    setSyncingCatalog(true);
    try {
      const st = await api.ensureMarketCatalog(true);
      setCatalogStatus(st);
      onNotify(
        st.warning ??
          (language === "es"
            ? `Catálogo actualizado: ${formatSilver(st.total_items, language)} objetos.`
            : `Catalog refreshed: ${formatSilver(st.total_items, language)} items.`),
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setSyncingCatalog(false);
    }
  }

  async function handleCacheDurationChange(secs: number) {
    await onSaveConfig({ ...config, price_cache_ttl_secs: secs });
    onNotify(
      language === "es"
        ? "Duración de caché actualizada."
        : "Cache duration updated.",
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title={t.settingsTitle} subtitle={t.settingsSubtitle} />

      {/* Language Preferences */}
      <Panel className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#090A0D]">
              <Globe className="h-4 w-4 text-zinc-300" />
            </div>
            <div>
              <h3 className="text-sm font-medium text-zinc-100">
                {t.settingsLanguageTitle}
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                {t.settingsLanguageDesc}
              </p>
            </div>
          </div>

          <div className="flex rounded-md border border-white/[0.08] bg-[#090A0D] p-0.5">
            <button
              type="button"
              onClick={() => onChangeLanguage("es")}
              className={`rounded px-4 py-1.5 text-xs font-medium transition-colors ${
                language === "es"
                  ? "bg-zinc-100 text-[#090A0D]"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Español
            </button>
            <button
              type="button"
              onClick={() => onChangeLanguage("en")}
              className={`rounded px-4 py-1.5 text-xs font-medium transition-colors ${
                language === "en"
                  ? "bg-zinc-100 text-[#090A0D]"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              English
            </button>
          </div>
        </div>
      </Panel>

      {/* Cache Stats & Management */}
      <Panel className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-medium text-zinc-100">
              {t.settingsCacheTitle}
            </h3>
            <p className="mt-0.5 text-xs text-zinc-400">
              {t.settingsCacheDesc}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-xs text-zinc-400">
              {language === "es" ? "Vigencia precios" : "Price freshness"}
            </label>
            <select
              value={config.price_cache_ttl_secs}
              onChange={(e) =>
                void handleCacheDurationChange(Number(e.target.value))
              }
              className="wl-input rounded-md px-2.5 py-1.5 text-xs"
            >
              {CACHE_DURATIONS.map((opt) => (
                <option key={opt.secs} value={opt.secs}>
                  {language === "es" ? opt.labelEs : opt.labelEn}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard
            label={language === "es" ? "Precios en caché" : "Cached prices"}
            value={formatSilver(cacheStats?.price_cache_rows ?? 0, language)}
          />
          <KpiCard
            label={language === "es" ? "Catálogo de objetos" : "Item catalog"}
            value={formatSilver(catalogStatus?.total_items ?? 0, language)}
            tone="emerald"
          />
          <KpiCard
            label={language === "es" ? "Splits y auditorías" : "Splits & audits"}
            value={String(
              (cacheStats?.split_records_count ?? 0) +
                (cacheStats?.audit_sessions_count ?? 0),
            )}
          />
          <KpiCard
            label={language === "es" ? "Muertes revisadas" : "Reviewed deaths"}
            value={String(cacheStats?.regear_reviews_count ?? 0)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3">
          <button
            type="button"
            disabled={clearing}
            onClick={() => void handleClearPriceCache()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-1.5 text-xs font-medium text-[#EF4444] transition-colors hover:bg-[#EF4444]/20 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t.clearPriceCacheBtn}
          </button>
          <button
            type="button"
            disabled={syncingCatalog}
            onClick={() => void handleRefreshCatalog()}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncingCatalog ? "animate-spin" : ""}`}
            />
            {t.refreshCatalogBtn}
          </button>
        </div>
      </Panel>

      {/* About & Version */}
      <Panel className="p-5">
        <div className="flex items-start gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#090A0D]">
            <Info className="h-4 w-4 text-zinc-300" />
          </div>
          <div className="flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium text-zinc-100">
                {t.settingsAboutTitle}
              </h3>
              <span className="num-mono rounded border border-white/[0.1] bg-[#090A0D] px-2 py-0.5 text-[11px] text-zinc-300">
                v0.1.0
              </span>
              <span className="rounded border border-white/[0.08] bg-[#090A0D] px-2 py-0.5 text-[11px] text-zinc-400">
                GPL-3.0
              </span>
            </div>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              {t.settingsAboutDesc}
            </p>
            <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-zinc-500">
              <span className="inline-flex items-center gap-1.5 text-[#10B981]">
                <ShieldCheck className="h-3.5 w-3.5" />
                {language === "es"
                  ? "100% seguro para Albion (sin overlays)"
                  : "100% Albion-safe (zero overlays)"}
              </span>
              <span className="inline-flex items-center gap-1.5 text-zinc-400">
                <BookOpen className="h-3.5 w-3.5" />
                {language === "es"
                  ? "Datos guardados localmente en tu equipo"
                  : "All records saved locally on your device"}
              </span>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
