import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  Copy,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { AvatarPickerModal } from "../components/AvatarPickerModal";
import { PlayerAvatar } from "../components/PlayerAvatar";
import { PageHeader, Panel } from "../components/ui";
import {
  normalizeAvatarKey,
  processAvatarFile,
  resolveCustomPlayerAvatar,
  resolvePlayerAvatar,
  resolvePlayerAvatarFrame,
  saveLocalAvatarFrame,
} from "../lib/avatar";
import { formatSilver, TEXT } from "../lib/i18n";
import { subscribeListenerStatus } from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  AppConfig,
  AvatarFrameId,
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
  const currentFrame = resolvePlayerAvatarFrame(config, currentPlayerName);
  const hasCustomAvatar = Boolean(
    resolveCustomPlayerAvatar(config, currentPlayerName),
  );
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);

  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(
    null,
  );
  const [clearing, setClearing] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  // Live detection state
  const [listenerStatus, setListenerStatus] =
    useState<ListenerStatusPayload | null>(null);
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [diagnostic, setDiagnostic] = useState<PermissionDiagnostic | null>(
    null,
  );
  const [showPermissionHelp, setShowPermissionHelp] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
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
          ? `Caché limpiada (${removed} registros).`
          : `Cache cleared (${removed} entries).`,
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
            : `Catalog updated (${formatSilver(st.total_items, language)}).`),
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
      onNotify(isEs ? "Avatar guardado." : "Avatar saved.");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSelectAvatarValue(avatarValue: string | null) {
    const key = normalizeAvatarKey(currentPlayerName);
    const nextAvatars = { ...(config.player_avatars ?? {}) };
    if (key) {
      if (avatarValue) {
        nextAvatars[key] = avatarValue;
      } else {
        delete nextAvatars[key];
      }
    }
    await onSaveConfig({
      ...config,
      player_avatar: avatarValue,
      player_avatars: nextAvatars,
    });
    onNotify(
      avatarValue
        ? isEs
          ? "Avatar actualizado."
          : "Avatar updated."
        : isEs
          ? "Retrato restaurado."
          : "Portrait reset.",
    );
  }

  async function handleRemoveAvatar() {
    await handleSelectAvatarValue(null);
  }

  const connState =
    listenerStatus?.state ?? (liveEnabled ? "waiting" : "disabled");
  const needsPermission =
    connState === "permission_required" ||
    connState === "error" ||
    Boolean(diagnostic?.needs_permission);

  const statusMeta =
    connState === "connected"
      ? {
          label: isEs ? "Conectado" : "Connected",
          dotCls: "bg-emerald-400",
          pulse: true,
          titleCls: "text-[#6EE7B7]",
        }
      : connState === "permission_required" || connState === "error"
        ? {
            label: isEs ? "Permiso necesario" : "Permission needed",
            dotCls: "bg-[#F87171]",
            pulse: false,
            titleCls: "text-[#FCA5A5]",
          }
        : connState === "disabled"
          ? {
              label: isEs ? "Desactivado" : "Off",
              dotCls: "bg-zinc-500",
              pulse: false,
              titleCls: "text-zinc-400",
            }
          : {
              label: isEs ? "Esperando a Albion" : "Waiting for Albion",
              dotCls: "bg-sky-400",
              pulse: true,
              titleCls: "text-sky-300",
            };

  return (
    <div className="mx-auto max-w-[860px] space-y-4 pb-8">
      <PageHeader title={t.settingsTitle} />

      {/* Section 1 — Detección en vivo */}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.04]">
              <Radio className="h-5 w-5 text-zinc-300" />
            </div>

            <div className="min-w-0">
              <div className="text-[12px] font-medium text-zinc-400">
                {isEs ? "Detección en vivo" : "Live detection"}
              </div>
              <div className="mt-1 flex items-center gap-2.5">
                <span className="relative flex h-2.5 w-2.5 shrink-0">
                  {statusMeta.pulse && (
                    <span
                      className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-65 ${statusMeta.dotCls}`}
                    />
                  )}
                  <span
                    className={`relative inline-flex h-2.5 w-2.5 rounded-full ${statusMeta.dotCls}`}
                  />
                </span>
                <span
                  className={`text-[18px] font-bold leading-none tracking-tight ${statusMeta.titleCls}`}
                >
                  {statusMeta.label}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {needsPermission && (
              <button
                type="button"
                onClick={() => setShowPermissionHelp((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/40 bg-[#F87171]/14 px-3.5 py-2 text-[13px] font-semibold text-[#FCA5A5] transition-colors hover:bg-[#F87171]/22"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>{isEs ? "Cómo activar" : "How to enable"}</span>
              </button>
            )}

            <button
              type="button"
              disabled={captureBusy}
              onClick={() => void handleResetSession()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
            >
              <RotateCcw className="h-3.5 w-3.5 text-zinc-300" />
              <span>{t.homeResetSession}</span>
            </button>

            <button
              type="button"
              role="switch"
              aria-label={isEs ? "Detección en vivo" : "Live detection"}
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
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                liveEnabled
                  ? "border-emerald-400/45 bg-emerald-400/85"
                  : "border-white/[0.15] bg-white/[0.1]"
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-[#08080A] shadow transition-transform ${
                  liveEnabled ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Short 1-step OS permission guide (opens from "Cómo activar") */}
        {needsPermission && showPermissionHelp && (
          <div className="space-y-3 border-t border-white/[0.08] bg-white/[0.02] px-5 py-4 text-[13px] text-zinc-200">
            <p className="leading-relaxed text-zinc-300">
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
                <code className="code-mono flex-1 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0B0E14] px-3 py-2 text-[12px] text-zinc-100">
                  {diagnostic.command_hint}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand()}
                  className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[12.5px]"
                >
                  {copiedCmd ? (
                    <Check className="h-3.5 w-3.5 text-[#34D399]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-zinc-300" />
                  )}
                  <span>{isEs ? "Copiar" : "Copy"}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </Panel>

      {/* Section 2 — Perfil e idioma */}
      <Panel className="overflow-hidden">
        <div className="border-b border-white/[0.08] px-5 py-3">
          <h3 className="text-[14.5px] font-semibold tracking-tight text-zinc-50">
            {isEs ? "Perfil e idioma" : "Profile & language"}
          </h3>
        </div>

        <div className="divide-y divide-white/[0.07]">
          {/* Character Avatar Row */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="flex items-center gap-3.5">
              <PlayerAvatar
                src={currentAvatar}
                playerName={currentPlayerName}
                frame={currentFrame}
                size={54}
              />
              <div className="min-w-0">
                <div className="truncate text-[14.5px] font-semibold text-zinc-100">
                  {currentPlayerName ?? (isEs ? "Personaje" : "Character")}
                </div>
                <div className="text-[12px] text-zinc-400">
                  {isEs
                    ? "Retrato oficial o imagen propia"
                    : "Official portrait or custom photo"}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleAvatarUpload(e)}
              />
              <button
                type="button"
                onClick={() => setAvatarPickerOpen(true)}
                className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px]"
              >
                <span>{isEs ? "Elegir avatar" : "Choose avatar"}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px]"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>{isEs ? "Subir imagen" : "Upload photo"}</span>
              </button>
              {hasCustomAvatar && (
                <button
                  type="button"
                  onClick={() => void handleRemoveAvatar()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/12 px-3 py-1.5 text-[13px] font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{isEs ? "Restaurar" : "Reset"}</span>
                </button>
              )}
            </div>
          </div>

          {currentPlayerName && (
            <AvatarPickerModal
              open={avatarPickerOpen}
              language={language}
              playerName={currentPlayerName}
              currentAvatar={currentAvatar}
              currentFrame={currentFrame}
              hasCustomSelection={hasCustomAvatar}
              onSelectAvatar={handleSelectAvatarValue}
              onSelectFrame={(frame: AvatarFrameId) => {
                const key = normalizeAvatarKey(currentPlayerName);
                if (!key) return;
                saveLocalAvatarFrame(currentPlayerName, frame);
                const nextFrames = { ...(config.player_avatar_frames ?? {}) };
                if (frame === "none") {
                  delete nextFrames[key];
                } else {
                  nextFrames[key] = frame;
                }
                return onSaveConfig({
                  ...config,
                  player_avatar_frames: nextFrames,
                });
              }}
              onClose={() => setAvatarPickerOpen(false)}
            />
          )}

          {/* Language Row */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="text-[14px] font-medium text-zinc-100">
              {t.settingsLanguageTitle}
            </div>

            <div className="flex rounded-lg border border-white/[0.08] bg-[#0B0E14] p-1">
              <button
                type="button"
                onClick={() => onChangeLanguage("es")}
                className={`rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                  language === "es"
                    ? "bg-zinc-100 text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                Español
              </button>
              <button
                type="button"
                onClick={() => onChangeLanguage("en")}
                className={`rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                  language === "en"
                    ? "bg-zinc-100 text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                English
              </button>
            </div>
          </div>
        </div>
      </Panel>

      {/* Section 3 — Datos de mercado */}
      <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div>
          <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
            {isEs ? "Datos de mercado" : "Market data"}
          </h3>
          <p className="mt-0.5 text-[12.5px] text-zinc-400">
            {isEs
              ? "Actualiza la lista de objetos o limpia precios guardados."
              : "Refresh the item catalog or clear saved prices."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncingCatalog}
            onClick={() => void handleRefreshCatalog()}
            className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncingCatalog ? "animate-spin" : ""}`}
            />
            <span>{isEs ? "Actualizar catálogo" : "Update catalog"}</span>
          </button>
          <button
            type="button"
            disabled={clearing}
            onClick={() => void handleClearPriceCache()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/12 px-3.5 py-2 text-[13px] font-medium text-[#FCA5A5] transition-colors hover:bg-[#F87171]/22 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{isEs ? "Limpiar caché" : "Clear cache"}</span>
          </button>
        </div>
      </Panel>

      {/* Collapsed by default — Opciones avanzadas */}
      <Panel className="overflow-hidden">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-white/[0.025]"
        >
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="h-4 w-4 text-zinc-400" />
            <span className="text-[14px] font-semibold text-zinc-200">
              {isEs ? "Opciones avanzadas" : "Advanced options"}
            </span>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-zinc-400 transition-transform duration-200 ${
              advancedOpen ? "rotate-180" : ""
            }`}
          />
        </button>

        {advancedOpen && (
          <div className="space-y-4 border-t border-white/[0.08] p-5">
            {/* Network Adapter */}
            <div className="space-y-1.5">
              <label className="text-[12.5px] font-medium text-zinc-300">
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
                  className="wl-input flex-1 rounded-lg px-3 py-2 text-[13px]"
                >
                  <option value="auto">
                    {isEs
                      ? "Automático (recomendado)"
                      : "Automatic (recommended)"}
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
                  className="wl-btn-secondary rounded-lg p-2 text-zinc-300 hover:text-zinc-50"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Calibration Log */}
            <div className="space-y-2.5 border-t border-white/[0.07] pt-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13px] font-medium text-zinc-200">
                  {isEs ? "Registro de calibración" : "Calibration log"}
                </span>

                <button
                  type="button"
                  role="switch"
                  aria-label={
                    isEs ? "Registro de calibración" : "Calibration log"
                  }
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
                      ? "border-emerald-400/40 bg-emerald-400/85"
                      : "border-white/[0.12] bg-white/[0.1]"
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
                <div className="flex items-center gap-2 rounded-lg border border-white/[0.09] bg-white/[0.025] px-3 py-2 text-[12px] text-zinc-200">
                  <span className="code-mono flex-1 truncate">
                    {listenerStatus.debug_log_path}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyLogPath()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.12] px-2 py-1 text-[11.5px] font-medium text-zinc-100 hover:bg-white/[0.07]"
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

            {/* Cache TTL & Raw Catalog Counts */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.07] pt-4">
              <div>
                <div className="text-[13px] font-medium text-zinc-200">
                  {isEs ? "Vigencia de caché" : "Cache freshness"}
                </div>
                <div className="tabular-nums mt-0.5 text-[12px] text-zinc-400">
                  {formatSilver(catalogStatus?.total_items ?? 0, language)}{" "}
                  {isEs ? "objetos" : "items"} ·{" "}
                  {formatSilver(cacheStats?.price_cache_rows ?? 0, language)}{" "}
                  {isEs ? "precios guardados" : "cached prices"}
                </div>
              </div>

              <select
                value={config.price_cache_ttl_secs}
                aria-label={isEs ? "Vigencia de caché" : "Cache freshness"}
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
        )}
      </Panel>
    </div>
  );
}
