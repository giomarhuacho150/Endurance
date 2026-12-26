import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Radio,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { PageHeader, Panel } from "../components/ui";
import {
  normalizeAvatarKey,
  playerInitials,
  processAvatarFile,
  resolvePlayerAvatar,
} from "../lib/avatar";
import { formatSilver, TEXT } from "../lib/i18n";
import { subscribeListenerStatus } from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  AppConfig,
  CacheStats,
  CatalogStatus,
  Language,
  ListenerStatusPayload,
  NetworkAdapterInfo,
  PermissionDiagnostic,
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
  const isEs = language === "es";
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

  // Live game connection state
  const [listenerStatus, setListenerStatus] =
    useState<ListenerStatusPayload | null>(null);
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [diagnostic, setDiagnostic] = useState<PermissionDiagnostic | null>(
    null,
  );
  const [showPermissionHelp, setShowPermissionHelp] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedLogPath, setCopiedLogPath] = useState(false);

  const liveEnabled =
    listenerStatus?.enabled ?? config.live_capture_enabled ?? true;
  const selectedAdapter = config.capture_adapter ?? "auto";
  const debugLogEnabled =
    listenerStatus?.debug_log_enabled ?? config.capture_debug_log ?? false;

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

  const loadCaptureInfo = useCallback(async () => {
    try {
      const [st, list, diag] = await Promise.all([
        api.getListenerStatus(),
        api.listNetworkAdapters(),
        api.getCaptureDiagnostic(),
      ]);
      setListenerStatus(st);
      setAdapters(list);
      setDiagnostic(st.diagnostic ?? diag);
    } catch {
      /* ignore outside Tauri */
    }
  }, []);

  useEffect(() => {
    void loadStats();
    void loadCaptureInfo();

    let active = true;
    let unlisten = () => {};
    void subscribeListenerStatus((next) => {
      if (!active) return;
      setListenerStatus(next);
      if (next.diagnostic) {
        setDiagnostic(next.diagnostic);
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      active = false;
      unlisten();
    };
  }, [loadStats, loadCaptureInfo]);

  async function applyCaptureUpdate(next: {
    enabled: boolean;
    adapterId: string | null;
    debugLogEnabled: boolean;
  }) {
    setCaptureBusy(true);
    try {
      const updated = await api.configureLiveCapture({
        enabled: next.enabled,
        adapter_id: next.adapterId,
        debug_log_enabled: next.debugLogEnabled,
      });
      setListenerStatus(updated);
      if (updated.diagnostic) setDiagnostic(updated.diagnostic);
      await onSaveConfig({
        ...config,
        live_capture_enabled: next.enabled,
        capture_adapter: next.adapterId,
        capture_debug_log: next.debugLogEnabled,
      });
    } catch (err) {
      onNotify(String(err));
    } finally {
      setCaptureBusy(false);
    }
  }

  async function handleResetSession() {
    setCaptureBusy(true);
    try {
      const snap = await api.resetLiveSession();
      setListenerStatus(snap.listener_status);
      onNotify(isEs ? "Sesión reiniciada." : "Session reset.");
    } catch (err) {
      onNotify(String(err));
    } finally {
      setCaptureBusy(false);
    }
  }

  async function handleCopyCommand() {
    const cmd = diagnostic?.command_hint;
    if (!cmd) return;
    if (await copyToClipboard(cmd)) {
      setCopiedCmd(true);
      onNotify(t.copied);
      setTimeout(() => setCopiedCmd(false), 1800);
    }
  }

  async function handleCopyLogPath() {
    const path = listenerStatus?.debug_log_path;
    if (!path) return;
    if (await copyToClipboard(path)) {
      setCopiedLogPath(true);
      onNotify(t.copied);
      setTimeout(() => setCopiedLogPath(false), 1800);
    }
  }

  async function handleClearPriceCache() {
    setClearing(true);
    try {
      const removed = await api.clearPriceCache();
      await loadStats();
      onNotify(
        isEs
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
          (isEs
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
    onNotify(isEs ? "Preferencia guardada." : "Preference saved.");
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
        isEs ? "Foto de perfil guardada." : "Profile photo saved.",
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
      isEs
        ? "Foto eliminada. Mostrando icono de arma."
        : "Photo removed. Showing weapon icon.",
    );
  }

  const connState = listenerStatus?.state ?? (liveEnabled ? "waiting" : "disabled");
  const statusPillMeta =
    connState === "connected"
      ? {
          cls: "border-emerald-400/30 bg-emerald-400/12 text-[#34D399]",
          dotCls: "bg-emerald-400",
          label: isEs ? "Conectado a Albion" : "Connected to Albion",
        }
      : connState === "permission_required" || connState === "error"
        ? {
            cls: "border-[#F87171]/35 bg-[#F87171]/12 text-[#FCA5A5]",
            dotCls: "bg-[#F87171]",
            label: isEs ? "Permiso necesario" : "Permission needed",
          }
        : connState === "disabled"
          ? {
              cls: "border-white/[0.09] bg-white/[0.04] text-[#98989F]",
              dotCls: "bg-[#71717A]",
              label: isEs ? "Desactivado" : "Off",
            }
          : {
              cls: "border-[#E2B866]/30 bg-[#E2B866]/10 text-[#E2B866]",
              dotCls: "bg-[#E2B866]",
              label: isEs ? "Esperando a Albion" : "Waiting for Albion",
            };

  return (
    <div className="space-y-6 pb-6">
      <PageHeader title={t.settingsTitle} />

      <div className="space-y-4">
        {/* Game Connection Card */}
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <Radio className="h-4 w-4 text-[#E2B866]" />
              <div>
                <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                  {isEs ? "Conexión con el juego" : "Game connection"}
                </h3>
                <p className="mt-0.5 text-[12.5px] text-[#98989F]">
                  {isEs
                    ? "Detecta tu partida de Albion de forma pasiva para mostrar objetos, cofres, daño y grupo en vivo."
                    : "Passively detects your Albion session to show live pickups, chests, combat stats, and party."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span
                className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${statusPillMeta.cls}`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${statusPillMeta.dotCls}`}
                />
                <span>{statusPillMeta.label}</span>
              </span>

              <button
                type="button"
                role="switch"
                aria-checked={liveEnabled}
                disabled={captureBusy}
                onClick={() =>
                  void applyCaptureUpdate({
                    enabled: !liveEnabled,
                    adapterId:
                      selectedAdapter === "auto" ? null : selectedAdapter,
                    debugLogEnabled,
                  })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                  liveEnabled
                    ? "border-emerald-400/40 bg-emerald-400/80"
                    : "border-white/[0.12] bg-white/[0.08]"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-[#08080A] shadow transition-transform ${
                    liveEnabled ? "translate-x-5.5" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="space-y-4 p-5">
            {/* Network Adapter Selector + Reset Session */}
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-[240px] flex-1 space-y-1.5">
                <label className="text-[12px] font-medium text-[#98989F]">
                  {isEs ? "Adaptador de red" : "Network adapter"}
                </label>
                <div className="flex items-center gap-2">
                  <select
                    value={selectedAdapter}
                    disabled={captureBusy}
                    onChange={(e) => {
                      const val = e.target.value;
                      void applyCaptureUpdate({
                        enabled: liveEnabled,
                        adapterId: val === "auto" ? null : val,
                        debugLogEnabled,
                      });
                    }}
                    className="wl-input flex-1 rounded-xl px-3 py-2 text-[13px]"
                  >
                    <option value="auto">
                      {isEs ? "Automático (recomendado)" : "Automatic (recommended)"}
                    </option>
                    {adapters.map((ad) => (
                      <option key={ad.id} value={ad.id}>
                        {ad.label}
                        {ad.addresses[0] ? ` · ${ad.addresses[0]}` : ""}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void loadCaptureInfo()}
                    title={isEs ? "Detectar adaptadores" : "Refresh adapters"}
                    className="wl-btn-secondary rounded-xl p-2.5 text-[#98989F] hover:text-[#FAFAFA]"
                  >
                    <RefreshCw className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={captureBusy}
                onClick={() => void handleResetSession()}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px]"
              >
                <RotateCcw className="h-3.5 w-3.5 text-[#98989F]" />
                <span>{t.homeResetSession}</span>
              </button>
            </div>

            {/* Expandable 1-step OS Permission Guide */}
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02]">
              <button
                type="button"
                onClick={() => setShowPermissionHelp((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-[12.5px] font-medium text-[#D4D4D8] transition-colors hover:text-[#FAFAFA]"
              >
                <span>
                  {isEs ? "Ver cómo activar" : "How to enable"}
                </span>
                {showPermissionHelp ? (
                  <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#8E8E93]" />
                )}
              </button>

              {showPermissionHelp && (
                <div className="space-y-2.5 border-t border-white/[0.06] px-4 py-3 text-[12.5px] text-[#98989F]">
                  <p className="leading-relaxed">
                    {diagnostic
                      ? isEs
                        ? diagnostic.summary_es
                        : diagnostic.summary_en
                      : isEs
                        ? "Concede el permiso de lectura de red de tu sistema operativo y reinicia Pandora."
                        : "Grant passive network read permission on your OS and restart Pandora."}
                  </p>
                  {diagnostic?.command_hint && (
                    <div className="flex items-center gap-2">
                      <code className="code-mono flex-1 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#07070A] px-3 py-2 text-[11.5px] text-[#FAFAFA]">
                        {diagnostic.command_hint}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyCommand()}
                        className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 text-[12px]"
                      >
                        {copiedCmd ? (
                          <Check className="h-3.5 w-3.5 text-[#34D399]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{isEs ? "Copiar" : "Copy"}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Discreet Calibration Log Toggle (OFF by default) */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3.5">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[#D4D4D8]">
                  {isEs ? "Registro de calibración" : "Calibration log"}
                </div>
                <p className="mt-0.5 text-[11.5px] text-[#8E8E93]">
                  {isEs
                    ? "Opcional. Guarda códigos de actividad de partida en tu carpeta local para ajustar tras parches de Albion."
                    : "Optional. Saves game activity codes locally to calibrate after Albion patches."}
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={debugLogEnabled}
                disabled={captureBusy}
                onClick={() =>
                  void applyCaptureUpdate({
                    enabled: liveEnabled,
                    adapterId:
                      selectedAdapter === "auto" ? null : selectedAdapter,
                    debugLogEnabled: !debugLogEnabled,
                  })
                }
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                  debugLogEnabled
                    ? "border-[#E2B866]/50 bg-[#E2B866]"
                    : "border-white/[0.12] bg-white/[0.08]"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#08080A] shadow transition-transform ${
                    debugLogEnabled ? "translate-x-4.5" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>

            {debugLogEnabled && listenerStatus?.debug_log_path && (
              <div className="flex items-center gap-2 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[11.5px] text-[#98989F]">
                <span className="code-mono flex-1 truncate">
                  {listenerStatus.debug_log_path}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyLogPath()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.1] px-2 py-1 text-[11px] font-medium text-[#FAFAFA] hover:bg-white/[0.06]"
                >
                  {copiedLogPath ? (
                    <Check className="h-3 w-3 text-[#34D399]" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{isEs ? "Copiar ruta" : "Copy path"}</span>
                </button>
              </div>
            )}
          </div>
        </Panel>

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
                  {isEs ? "Foto de perfil" : "Profile photo"}
                  {currentPlayerName ? ` · ${currentPlayerName}` : ""}
                </h3>
                <p className="mt-0.5 text-[12.5px] text-[#98989F]">
                  {isEs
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
                {isEs ? "Subir imagen" : "Upload photo"}
              </button>
              {currentAvatar && (
                <button
                  type="button"
                  onClick={() => void handleRemoveAvatar()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 px-3 py-2 text-[13px] font-medium text-[#F87171] hover:bg-[#F87171]/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {isEs ? "Quitar" : "Remove"}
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
                {isEs ? "Datos de mercado" : "Market data"}
              </h3>
              <p className="tabular-nums mt-0.5 text-[13px] text-[#98989F]">
                {formatSilver(catalogStatus?.total_items ?? 0, language)}{" "}
                {isEs ? "objetos" : "items"} ·{" "}
                {formatSilver(cacheStats?.price_cache_rows ?? 0, language)}{" "}
                {isEs ? "precios" : "prices"}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-[12px] text-[#8E8E93]">
                {isEs ? "Vigencia" : "Freshness"}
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
                    {isEs ? opt.labelEs : opt.labelEn}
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
