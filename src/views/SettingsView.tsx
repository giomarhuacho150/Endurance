import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, RefreshCw, Trash2 } from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { PageHeader, Panel } from "../components/ui";
import {
  normalizeAvatarKey,
  playerInitials,
  processAvatarFile,
  resolvePlayerAvatar,
} from "../lib/avatar";
import { formatSilver, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AppConfig,
  CacheStats,
  CatalogStatus,
  Language,
  PlayerProfileSnapshot,
} from "../types/pandora";

interface SettingsViewProps {
  config: AppConfig;
  playerSnapshot?: PlayerProfileSnapshot | null;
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
  playerSnapshot = null,
  onChangeLanguage,
  onSaveConfig,
  onNotify,
}: SettingsViewProps) {
  const language = config.language;
  const t = TEXT[language];
  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentPlayerName = playerSnapshot?.name ?? config.player_name ?? null;
  const currentAvatar = resolvePlayerAvatar(config, currentPlayerName);
  const currentWeapon =
    playerSnapshot?.latest_equipment.MainHand?.Type ??
    config.player_main_weapon ??
    null;

  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(
    null,
  );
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
          ? `Precios limpiados (${removed} registros).`
          : `Prices cleared (${removed} entries).`,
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
            ? `Catálogo actualizado (${formatSilver(st.total_items, language)}).`
            : `Catalog refreshed (${formatSilver(st.total_items, language)}).`),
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
      language === "es" ? "Preferencia guardada." : "Preference saved.",
    );
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await processAvatarFile(file);
      const key = normalizeAvatarKey(currentPlayerName);
      const nextAvatars = { ...(config.player_avatars ?? {}) };
      if (key) {
        nextAvatars[key] = dataUrl;
      }
      await onSaveConfig({
        ...config,
        player_avatar: dataUrl,
        player_avatars: nextAvatars,
      });
      onNotify(
        language === "es"
          ? "Foto de perfil guardada."
          : "Profile photo saved.",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRemoveAvatar() {
    const key = normalizeAvatarKey(currentPlayerName);
    const nextAvatars = { ...(config.player_avatars ?? {}) };
    if (key) {
      delete nextAvatars[key];
    }
    await onSaveConfig({
      ...config,
      player_avatar: null,
      player_avatars: nextAvatars,
    });
    onNotify(
      language === "es"
        ? "Foto eliminada. Mostrando icono de arma."
        : "Photo removed. Showing weapon icon.",
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title={t.settingsTitle} />

      <div className="space-y-4">
          {/* Player Avatar (sole avatar manager, scoped per character name) */}
          <Panel className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-white/[0.08] bg-[#17171A]">
                  {currentAvatar ? (
                    <img
                      src={currentAvatar}
                      alt={currentPlayerName ?? "Player"}
                      className="h-full w-full object-cover"
                    />
                  ) : currentWeapon ? (
                    <AlbionItemIcon
                      itemId={currentWeapon}
                      size={48}
                      className="!rounded-none !border-0 !bg-transparent"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-[14px] font-semibold text-[#FAFAFA]">
                      {playerInitials(currentPlayerName)}
                    </span>
                  )}
                </div>
                <div>
                  <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                    {language === "es" ? "Foto de perfil" : "Profile photo"}
                    {currentPlayerName ? ` · ${currentPlayerName}` : ""}
                  </h3>
                  <p className="mt-0.5 text-[12.5px] text-[#98989F]">
                    {language === "es"
                      ? "Cada personaje mantiene su propia foto al cambiar de jugador."
                      : "Each character keeps its own photo when switching players."}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleAvatarUpload(e)}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
                >
                  <Camera className="h-3.5 w-3.5" />
                  {language === "es" ? "Subir imagen" : "Upload photo"}
                </button>
                {currentAvatar && (
                  <button
                    type="button"
                    onClick={() => void handleRemoveAvatar()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 px-3 py-2 text-[13px] font-medium text-[#F87171] hover:bg-[#F87171]/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {language === "es" ? "Quitar" : "Remove"}
                  </button>
                )}
              </div>
            </div>
          </Panel>

          {/* Language */}
          <Panel className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                  {t.settingsLanguageTitle}
                </h3>
              </div>

              <div className="flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-1">
                <button
                  type="button"
                  onClick={() => onChangeLanguage("es")}
                  className={`rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                    language === "es"
                      ? "bg-[#FAFAFA] text-[#08080A]"
                      : "text-[#8E8E93] hover:text-[#FAFAFA]"
                  }`}
                >
                  Español
                </button>
                <button
                  type="button"
                  onClick={() => onChangeLanguage("en")}
                  className={`rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                    language === "en"
                      ? "bg-[#FAFAFA] text-[#08080A]"
                      : "text-[#8E8E93] hover:text-[#FAFAFA]"
                  }`}
                >
                  English
                </button>
              </div>
            </div>
          </Panel>

          {/* Market Data & Catalog */}
          <Panel className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                  {language === "es" ? "Datos de mercado" : "Market data"}
                </h3>
                <p className="tabular-nums mt-0.5 text-[13px] text-[#98989F]">
                  {formatSilver(catalogStatus?.total_items ?? 0, language)}{" "}
                  {language === "es" ? "objetos" : "items"}{" "}
                  · {formatSilver(cacheStats?.price_cache_rows ?? 0, language)}{" "}
                  {language === "es" ? "precios" : "prices"}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <label className="text-[12px] text-[#8E8E93]">
                  {language === "es" ? "Vigencia" : "Freshness"}
                </label>
                <select
                  value={config.price_cache_ttl_secs}
                  onChange={(e) =>
                    void handleCacheDurationChange(Number(e.target.value))
                  }
                  className="wl-input rounded-lg px-3 py-1.5 text-[13px]"
                >
                  {CACHE_DURATIONS.map((opt) => (
                    <option key={opt.secs} value={opt.secs}>
                      {language === "es" ? opt.labelEs : opt.labelEn}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 border-t border-white/[0.07] pt-3.5">
              <button
                type="button"
                disabled={syncingCatalog}
                onClick={() => void handleRefreshCatalog()}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingCatalog ? "animate-spin" : ""}`}
                />
                {t.refreshCatalogBtn}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearPriceCache()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-2 text-[13px] font-medium text-[#F87171] transition-colors hover:bg-[#F87171]/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t.clearPriceCacheBtn}
              </button>
            </div>
          </Panel>
      </div>
    </div>
  );
}
