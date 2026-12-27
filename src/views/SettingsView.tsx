import { useCallback, useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Heart,
  Monitor,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  GITHUB_REPO_URL,
  PandoraInfoDialog,
  type PandoraInfoDialogKind,
} from "../components/AppFooter";
import { PlayerAvatar } from "../components/PlayerAvatar";
import { PandoraShieldMark } from "../components/TopNav";
import { PageHeader } from "../components/ui";
import {
  resolvePlayerAvatar,
  resolvePlayerAvatarFrame,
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
  onOpenAvatarPicker: () => void;
  onNotify: (msg: string) => void;
}

const CACHE_DURATIONS = [
  { secs: 300, labelEs: "5 minutos", labelEn: "5 minutes" },
  { secs: 900, labelEs: "15 minutos", labelEn: "15 minutes" },
  { secs: 1800, labelEs: "30 minutos", labelEn: "30 minutes" },
  { secs: 3600, labelEs: "60 minutos", labelEn: "60 minutes" },
] as const;

type SettingsAnchor = "detection" | "profile" | "market" | "advanced" | "about";

export function SettingsView({
  config,
  playerSnapshot = null,
  onChangeLanguage,
  onSaveConfig,
  onOpenAvatarPicker,
  onNotify,
}: SettingsViewProps) {
  const language = config.language;
  const isEs = language === "es";
  const t = TEXT[language];

  const currentPlayerName = playerSnapshot?.name ?? config.player_name ?? null;
  const currentAvatar = resolvePlayerAvatar(config, currentPlayerName);
  const currentFrame = resolvePlayerAvatarFrame(config, currentPlayerName);

  const [activeAnchor, setActiveAnchor] = useState<SettingsAnchor>("detection");
  const [infoDialog, setInfoDialog] = useState<PandoraInfoDialogKind | null>(
    null,
  );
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
  const [showSetupGuide, setShowSetupGuide] = useState(false);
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

  function scrollToSection(id: SettingsAnchor) {
    setActiveAnchor(id);
    if (id === "advanced") setAdvancedOpen(true);
    const el = document.getElementById(`settings-${id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const connState =
    listenerStatus?.state ?? (liveEnabled ? "waiting" : "disabled");
  const needsSetup =
    connState === "permission_required" ||
    connState === "error" ||
    Boolean(diagnostic?.needs_permission);

  const statusMeta =
    connState === "connected"
      ? {
          label: isEs ? "Conectado" : "Connected",
          dotCls: "bg-emerald-400",
          textCls: "text-zinc-100",
        }
      : needsSetup
        ? {
            label: isEs ? "Requiere configuración" : "Setup required",
            dotCls: "bg-zinc-400",
            textCls: "text-zinc-200",
          }
        : connState === "disabled"
          ? {
              label: isEs ? "Desactivada" : "Off",
              dotCls: "bg-zinc-600",
              textCls: "text-zinc-400",
            }
          : {
              label: isEs ? "Esperando a Albion" : "Waiting for Albion",
              dotCls: "bg-zinc-300",
              textCls: "text-zinc-200",
            };

  const navAnchors: { id: SettingsAnchor; label: string }[] = [
    {
      id: "detection",
      label: isEs ? "Detección en vivo" : "Live detection",
    },
    { id: "profile", label: isEs ? "Perfil e idioma" : "Profile & language" },
    { id: "market", label: isEs ? "Datos de mercado" : "Market data" },
    { id: "advanced", label: isEs ? "Avanzado" : "Advanced" },
    { id: "about", label: isEs ? "Acerca de Pandora" : "About Pandora" },
  ];

  return (
    <div className="w-full space-y-6 pb-12">
      <PageHeader title={t.settingsTitle} />

      <div className="grid grid-cols-1 gap-8 md:grid-cols-[232px_minmax(0,1fr)] lg:gap-10">
        {/* Left Flat Section Anchor Navigation (PC Client Pattern) */}
        <aside className="min-w-0">
          <nav
            aria-label={t.settingsTitle}
            className="flex gap-1 overflow-x-auto md:sticky md:top-5 md:flex-col"
          >
            {navAnchors.map((item) => {
              const active = activeAnchor === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => scrollToSection(item.id)}
                  className={`whitespace-nowrap rounded-md px-3 py-2 text-left text-[13px] transition-colors ${
                    active
                      ? "bg-[#161619] font-semibold text-white"
                      : "font-medium text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Spacious Flat Hairline-Separated Settings Rows */}
        <div className="min-w-0 divide-y divide-white/[0.08] border-t border-white/[0.08] md:border-t-0">
          {/* 1. DETECCIÓN EN VIVO */}
          <section id="settings-detection" className="pb-7 md:pt-0">
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {isEs ? "Detección en vivo" : "Live detection"}
            </h3>
            <p className="mt-1 text-[13px] text-zinc-400">
              {isEs
                ? "Captura pasiva de solo lectura para registrar mazmorras, botín y combates."
                : "Passive read-only capture for dungeons, loot drops, and party combat."}
            </p>

            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {/* Status + Enable / Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div className="space-y-0.5">
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {isEs ? "Estado de conexión" : "Connection status"}
                  </div>
                  <div className="flex items-center gap-2 text-[12.5px]">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dotCls}`}
                    />
                    <span className={statusMeta.textCls}>
                      {statusMeta.label}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {needsSetup && (
                    <button
                      type="button"
                      onClick={() => setShowSetupGuide((prev) => !prev)}
                      className="wl-btn-secondary rounded-md px-3.5 py-1.5 text-[12.5px]"
                    >
                      {isEs ? "Activar detección" : "Enable detection"}
                    </button>
                  )}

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
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                      liveEnabled
                        ? "border-white/25 bg-zinc-100"
                        : "border-white/[0.14] bg-[#161619]"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                        liveEnabled
                          ? "translate-x-5.5 bg-[#09090B]"
                          : "translate-x-1 bg-zinc-400"
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Inline calm setup guide when user clicks Activar detección */}
              {needsSetup && showSetupGuide && (
                <div className="space-y-3 py-4 text-[13px] text-zinc-300">
                  <p className="leading-relaxed text-zinc-400">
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
                      <code className="code-mono flex-1 overflow-x-auto rounded-md border border-white/[0.08] bg-[#111113] px-3 py-2 text-[12px] text-zinc-200">
                        {diagnostic.command_hint}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyCommand()}
                        className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-2 text-[12px]"
                      >
                        {copiedCmd ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                        <span>{isEs ? "Copiar" : "Copy"}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Reset live session row */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {t.homeResetSession}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-zinc-500">
                    {isEs
                      ? "Pone a cero el temporizador, cofres y botín acumulado de la sesión actual."
                      : "Clears timer, chests, and accumulated loot for the current session."}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={captureBusy}
                  onClick={() => void handleResetSession()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{t.homeResetSession}</span>
                </button>
              </div>
            </div>
          </section>

          {/* 2. PERFIL E IDIOMA */}
          <section id="settings-profile" className="py-7">
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {isEs ? "Perfil e idioma" : "Profile & language"}
            </h3>

            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {/* Single clean Avatar row -> opens unified AvatarPickerModal */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div className="flex items-center gap-3.5">
                  <PlayerAvatar
                    src={currentAvatar}
                    playerName={currentPlayerName}
                    frame={currentFrame}
                    size={54}
                  />
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-zinc-100">
                      {currentPlayerName ?? (isEs ? "Personaje" : "Character")}
                    </div>
                    <div className="text-[12.5px] text-zinc-500">
                      {isEs
                        ? "Marco oficial de Albion, retrato o foto propia"
                        : "Official Albion frame, portrait, or custom photo"}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onOpenAvatarPicker}
                  className="wl-btn-secondary rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  {isEs ? "Cambiar avatar" : "Change avatar"}
                </button>
              </div>

              {/* Language Segmented Switch */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {t.settingsLanguageTitle}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-zinc-500">
                    {isEs
                      ? "Idioma de la interfaz y nombres de objetos."
                      : "Interface language and item names."}
                  </div>
                </div>

                <div className="flex rounded-md border border-white/[0.08] bg-[#111113] p-0.5">
                  <button
                    type="button"
                    onClick={() => onChangeLanguage("es")}
                    className={`rounded px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors ${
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
                    className={`rounded px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors ${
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
          </section>

          {/* 3. DATOS DE MERCADO */}
          <section id="settings-market" className="py-7">
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {isEs ? "Datos de mercado" : "Market data"}
            </h3>

            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {isEs ? "Catálogo de objetos" : "Item catalog"}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-zinc-500">
                    {isEs
                      ? "Sincroniza los nombres e iconos de objetos de Albion."
                      : "Sync Albion item names and identifiers."}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={syncingCatalog}
                  onClick={() => void handleRefreshCatalog()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-zinc-400 ${syncingCatalog ? "animate-spin" : ""}`}
                  />
                  <span>
                    {isEs ? "Actualizar catálogo" : "Update catalog"}
                  </span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {isEs ? "Caché de precios" : "Price cache"}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-zinc-500">
                    {isEs
                      ? "Borra las cotizaciones guardadas localmente para forzar consultas nuevas."
                      : "Clear locally cached quotes to fetch fresh prices."}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleClearPriceCache()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Limpiar caché" : "Clear cache"}</span>
                </button>
              </div>
            </div>
          </section>

          {/* 4. OPCIONES AVANZADAS (Collapsed clean disclosure row) */}
          <section id="settings-advanced" className="py-5">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-3 py-2 text-left transition-colors hover:text-white"
            >
              <div>
                <div className="text-[14px] font-semibold text-zinc-200">
                  {isEs ? "Opciones avanzadas" : "Advanced options"}
                </div>
                <div className="mt-0.5 text-[12px] text-zinc-500">
                  {isEs
                    ? "Adaptador de red, registro de calibración y vigencia de caché."
                    : "Network adapter, calibration log, and cache TTL."}
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 text-zinc-500 transition-transform duration-200 ${
                  advancedOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {advancedOpen && (
              <div className="mt-3 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {/* Network Adapter */}
                <div className="space-y-2 py-4">
                  <label className="text-[13px] font-medium text-zinc-200">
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
                      className="wl-input flex-1 rounded-md px-3 py-2 text-[13px]"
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
                      className="wl-btn-secondary rounded-md p-2 text-zinc-300 hover:text-zinc-50"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Calibration Log */}
                <div className="space-y-2.5 py-4">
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
                          ? "border-white/25 bg-zinc-100"
                          : "border-white/[0.14] bg-[#161619]"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                          debugLogEnabled
                            ? "translate-x-4.5 bg-[#09090B]"
                            : "translate-x-0.5 bg-zinc-400"
                        }`}
                      />
                    </button>
                  </div>

                  {debugLogEnabled && listenerStatus?.debug_log_path && (
                    <div className="flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#111113] px-3 py-2 text-[12px] text-zinc-200">
                      <span className="code-mono flex-1 truncate">
                        {listenerStatus.debug_log_path}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyLogPath()}
                        className="wl-btn-secondary inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11.5px]"
                      >
                        {copiedLogPath ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{isEs ? "Copiar ruta" : "Copy path"}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Cache TTL & Counts */}
                <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                  <div>
                    <div className="text-[13px] font-medium text-zinc-200">
                      {isEs ? "Vigencia de caché" : "Cache freshness"}
                    </div>
                    <div className="tabular-nums mt-0.5 text-[12px] text-zinc-500">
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
                    className="wl-input rounded-md px-3 py-1.5 text-[13px]"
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
          </section>

          {/* 5. ACERCA DE PANDORA */}
          <section id="settings-about" className="pt-7">
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {isEs ? "Acerca de Pandora" : "About Pandora"}
            </h3>
            <p className="mt-1 text-[13px] text-zinc-400">
              {isEs
                ? "Información de versión, documentación de sistema y cumplimiento con Albion Online."
                : "Version information, setup guides, and Albion Online compliance details."}
            </p>

            {/* Compact Signature Block with footer-art.gif */}
            <div className="mt-4 flex flex-col justify-between gap-5 rounded-xl border border-white/[0.08] bg-[#111113] p-5 sm:flex-row sm:items-center">
              <div className="flex min-w-0 items-start gap-3.5">
                <PandoraShieldMark size={38} />
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[16px] font-semibold tracking-tight text-zinc-100">
                      Pandora
                    </span>
                    <span className="code-mono rounded border border-white/[0.1] bg-[#161619] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">
                      v1.0
                    </span>
                    <span className="code-mono rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">
                      GPL-3.0
                    </span>
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-zinc-400">
                    {isEs
                      ? "Compañero open-source de escritorio para Albion Online · No afiliado a Sandbox Interactive GmbH."
                      : "Open-source desktop companion for Albion Online · Not affiliated with Sandbox Interactive GmbH."}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[12.5px]">
                    <button
                      type="button"
                      onClick={() => void api.openExternalUrl(GITHUB_REPO_URL)}
                      className="inline-flex items-center gap-1.5 font-medium text-zinc-300 transition-colors hover:text-white"
                    >
                      <span>
                        {isEs ? "Repositorio GitHub" : "GitHub Repository"}
                      </span>
                      <ExternalLink className="h-3 w-3 text-zinc-500" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void api.openExternalUrl(`${GITHUB_REPO_URL}#support`)
                      }
                      className="inline-flex items-center gap-1.5 font-medium text-zinc-400 transition-colors hover:text-zinc-100"
                    >
                      <Heart className="h-3 w-3 text-zinc-500" />
                      <span>
                        {isEs
                          ? "Apoyar el proyecto (opcional)"
                          : "Support the project (optional)"}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="relative h-[96px] w-[140px] shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#09090B]">
                <img
                  src="/assets/footer-art.gif"
                  alt={isEs ? "Hasta la próxima aventura" : "See you in Albion"}
                  draggable={false}
                  className="h-full w-full object-cover object-center opacity-88 contrast-[1.03] saturate-[0.92]"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background:
                      "radial-gradient(ellipse 84% 80% at 50% 48%, transparent 50%, rgba(9,9,11,0.74) 100%)",
                  }}
                />
              </div>
            </div>

            {/* Clean Inline Triggers for Windows Guide & Privacy/ToS Modals */}
            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {isEs ? "Guía de Windows" : "Windows Guide"}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-zinc-500">
                    {isEs
                      ? "Pasos para Npcap y reglas de Firewall en red local."
                      : "Npcap setup and local network Firewall steps."}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInfoDialog("windows")}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  <Monitor className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Abrir guía" : "Open guide"}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-zinc-100">
                    {isEs
                      ? "Privacidad y Cumplimiento ToS"
                      : "Privacy & ToS Compliance"}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-zinc-500">
                    {isEs
                      ? "Almacenamiento local offline-first y uso de solo lectura seguro."
                      : "Offline-first local storage and safe read-only design."}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInfoDialog("privacy")}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Ver detalles" : "View details"}</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>

      <PandoraInfoDialog
        kind={infoDialog}
        language={language}
        onClose={() => setInfoDialog(null)}
      />
    </div>
  );
}
