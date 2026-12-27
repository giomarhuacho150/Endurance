import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Heart,
  MessageCircle,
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
import {
  DEFAULT_SUPPORTERS_DATA,
  fetchSupportersData,
  formatSupporterSilver,
  type SupportersData,
} from "../data/supporters";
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
  openCaptureGuideNonce?: number;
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

type SettingsAnchor =
  | "detection"
  | "profile"
  | "market"
  | "advanced"
  | "guide"
  | "donations"
  | "about";

export function SettingsView({
  config,
  playerSnapshot = null,
  openCaptureGuideNonce = 0,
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
  const [showSetupGuide, setShowSetupGuide] = useState(
    openCaptureGuideNonce > 0,
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [authorizingCapture, setAuthorizingCapture] = useState(false);
  const [captureFeedback, setCaptureFeedback] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedLogPath, setCopiedLogPath] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (openCaptureGuideNonce > 0) {
      setShowSetupGuide(true);
      setActiveAnchor("detection");
    }
  }, [openCaptureGuideNonce]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Read-only Donations / Supporters Wall state
  const [supportersData, setSupportersData] = useState<SupportersData>(
    DEFAULT_SUPPORTERS_DATA,
  );
  const [copiedDiscord, setCopiedDiscord] = useState(false);

  const personalDiscord =
    supportersData.personalDiscord?.trim() || "mrbackedmil";
  const communityDiscordUrl = (
    supportersData.communityDiscordUrl ?? ""
  ).trim();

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
    void fetchSupportersData().then((data) => {
      if (active) setSupportersData(data);
    });

    let unlisten = () => {};
    void subscribeListenerStatus((next) => {
      if (!active) return;
      setListenerStatus(next);
      if (next.diagnostic) {
        setDiagnostic(next.diagnostic);
      }
      if (next.state === "waiting" || next.state === "connected") {
        setCaptureFeedback(null);
      }
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      active = false;
      unlisten();
    };
  }, [loadStats, loadCaptureInfo]);

  const sortedSupporters = useMemo(() => {
    return [...supportersData.supporters].sort((a, b) => b.silver - a.silver);
  }, [supportersData.supporters]);

  const totalSupportedSilver = useMemo(() => {
    return sortedSupporters.reduce((acc, entry) => acc + entry.silver, 0);
  }, [sortedSupporters]);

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

  async function handleAuthorizeCapture() {
    setAuthorizingCapture(true);
    setCaptureFeedback(null);
    try {
      const updated = await api.authorizeLiveCapture();
      setListenerStatus(updated);
      if (updated.diagnostic) setDiagnostic(updated.diagnostic);
      await loadCaptureInfo();
      if (updated.state === "waiting" || updated.state === "connected") {
        setShowSetupGuide(false);
        onNotify(
          isEs
            ? "Detección en vivo activada."
            : "Live detection enabled.",
        );
      } else if (updated.error_message) {
        setCaptureFeedback(updated.error_message);
      }
    } catch (err) {
      const raw = String(err).replace(/^Error:\s*/i, "").trim();
      setCaptureFeedback(
        raw ||
          (isEs
            ? "No se pudo completar la autorización. Puedes intentarlo de nuevo o usar el comando manual."
            : "Could not complete authorization. You can try again or use the manual command."),
      );
      await loadCaptureInfo();
    } finally {
      setAuthorizingCapture(false);
    }
  }

  async function handleCopyCommand() {
    const cmd = diagnostic?.command_hint;
    if (!cmd) return;
    if (await copyToClipboard(cmd)) {
      setCopiedCmd(true);
      onNotify(t.copied);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedCmd(false), 1800);
    }
  }

  async function handleCopyLogPath() {
    const path = listenerStatus?.debug_log_path;
    if (!path) return;
    if (await copyToClipboard(path)) {
      setCopiedLogPath(true);
      onNotify(t.copied);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedLogPath(false), 1800);
    }
  }

  async function handleCopyPersonalDiscord() {
    if (await copyToClipboard(personalDiscord)) {
      setCopiedDiscord(true);
      onNotify(
        isEs
          ? `Discord copiado: ${personalDiscord}`
          : `Discord copied: ${personalDiscord}`,
      );
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedDiscord(false), 1800);
    }
  }

  async function handleClearPriceCache() {
    setClearing(true);
    try {
      const removed = await api.clearPriceCache();
      await loadStats();
      onNotify(
        isEs
          ? `Precios guardados borrados (${removed}).`
          : `Saved prices cleared (${removed}).`,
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
          dotCls: "bg-[#52B788]",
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
    {
      id: "advanced",
      label: isEs ? "Opciones avanzadas" : "Advanced options",
    },
    {
      id: "guide",
      label: isEs ? "Guía y privacidad" : "Guide & privacy",
    },
    { id: "donations", label: isEs ? "Donaciones" : "Donations" },
    { id: "about", label: isEs ? "Acerca de Pandora" : "About Pandora" },
  ];

  return (
    <div className="w-full pt-2 pb-14">
      <div className="grid grid-cols-1 gap-8 md:grid-cols-[240px_minmax(0,1fr)] lg:gap-12">
        {/* Left Sticky Section Navigation */}
        <aside className="min-w-0">
          <div className="mb-3 hidden px-3.5 text-[12.5px] font-semibold tracking-tight text-zinc-500 md:block">
            {t.settingsTitle}
          </div>
          <nav
            aria-label={t.settingsTitle}
            className="flex gap-1.5 overflow-x-auto md:sticky md:top-5 md:flex-col md:gap-1"
          >
            {navAnchors.map((item) => {
              const active = activeAnchor === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => scrollToSection(item.id)}
                  className={`relative whitespace-nowrap rounded-lg border px-3.5 py-2.5 text-left text-[14px] transition-colors ${
                    active
                      ? "border-white/[0.1] bg-[#161619] font-semibold text-white"
                      : "border-transparent font-medium text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="hidden md:block absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-zinc-100"
                    />
                  )}
                  {item.label}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Bounded Content Column (max-w-[1120px]) */}
        <div className="min-w-0 max-w-[1120px] divide-y divide-white/[0.08] border-t border-white/[0.08] md:border-t-0">
          {/* 1. DETECCIÓN EN VIVO */}
          <section id="settings-detection" className="pb-8 md:pt-0">
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-100">
              {isEs ? "Detección en vivo" : "Live detection"}
            </h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-400">
              {isEs
                ? "Lectura automática en vivo para registrar mazmorras, botín y combates."
                : "Automatic live reading to track dungeons, loot, and combat."}
            </p>

            <div className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {/* Status + Enable / Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="space-y-1">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {isEs ? "Estado de conexión" : "Connection status"}
                  </div>
                  <div className="flex items-center gap-2 text-[13.5px]">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dotCls}`}
                    />
                    <span className={statusMeta.textCls}>
                      {statusMeta.label}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {needsSetup && (
                    <button
                      type="button"
                      onClick={() => setShowSetupGuide((prev) => !prev)}
                      className="wl-btn-secondary rounded-lg px-4 py-2 text-[13.5px]"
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
                <div className="space-y-3.5 py-5 text-[13.5px] text-zinc-300">
                  {diagnostic && (
                    <div className="text-[14px] font-semibold text-zinc-100">
                      {isEs ? diagnostic.title_es : diagnostic.title_en}
                    </div>
                  )}
                  <p className="leading-relaxed text-zinc-400">
                    {diagnostic
                      ? isEs
                        ? diagnostic.summary_es
                        : diagnostic.summary_en
                      : isEs
                        ? "Concede el permiso de lectura de red de tu sistema operativo y reinicia Pandora."
                        : "Grant network read permission on your OS and restart Pandora."}
                  </p>

                  {/* Actionable OS-specific primary action */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    {diagnostic?.os === "linux" && diagnostic.can_elevate_now && (
                      <button
                        type="button"
                        disabled={authorizingCapture || captureBusy}
                        onClick={() => void handleAuthorizeCapture()}
                        className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                      >
                        {authorizingCapture && (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        )}
                        <span>
                          {authorizingCapture
                            ? isEs
                              ? "Esperando autorización del sistema..."
                              : "Waiting for system authorization..."
                            : diagnostic.is_appimage
                              ? isEs
                                ? "Autorizar esta sesión"
                                : "Authorize this session"
                              : isEs
                                ? "Conceder permiso ahora"
                                : "Grant permission now"}
                        </span>
                      </button>
                    )}

                    {diagnostic?.action_url && (
                      <button
                        type="button"
                        onClick={() =>
                          void api.openExternalUrl(diagnostic.action_url!)
                        }
                        className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                      >
                        <span>
                          {isEs
                            ? "Descargar Npcap (npcap.com)"
                            : "Download Npcap (npcap.com)"}
                        </span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {diagnostic?.os === "windows" && (
                      <button
                        type="button"
                        disabled={authorizingCapture || captureBusy}
                        onClick={() => void handleAuthorizeCapture()}
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-zinc-400 ${authorizingCapture ? "animate-spin" : ""}`}
                        />
                        <span>
                          {isEs ? "Comprobar de nuevo" : "Check again"}
                        </span>
                      </button>
                    )}
                  </div>

                  {captureFeedback && (
                    <div
                      role="status"
                      className="rounded-lg border border-[#D4B475]/25 bg-[#D4B475]/[0.06] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-zinc-200"
                    >
                      {captureFeedback}
                    </div>
                  )}
                </div>
              )}

              <details className="bg-[#09090B] py-4">
                <summary className="cursor-pointer text-[13.5px] font-medium text-zinc-300 hover:text-zinc-100">
                  {isEs ? "Diagnóstico" : "Diagnostics"}
                </summary>
                <div className="mt-3 space-y-4">
                  <dl className="flex flex-wrap gap-x-8 gap-y-2 text-[13px] text-zinc-400">
                    {[
                      [isEs ? "Paquetes UDP" : "UDP packets", listenerStatus?.packets_seen],
                      [isEs ? "Eventos Photon" : "Photon events", listenerStatus?.events_decoded],
                      [isEs ? "Eventos de botín" : "Loot events", listenerStatus?.loot_events],
                    ].map(([label, count]) => (
                      <div key={label} className="flex items-center gap-2">
                        <dt>{label}</dt>
                        <dd className="font-medium tabular-nums text-zinc-100">
                          {(count ?? 0).toLocaleString(isEs ? "es-ES" : "en-US")}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {diagnostic?.command_hint &&
                    !diagnostic.command_hint.startsWith("https://") && (
                      <div className="space-y-1.5">
                        {diagnostic.is_appimage && (
                          <div className="text-[12px] font-medium text-zinc-500">
                            {isEs
                              ? "Opción permanente (extraer una vez y aplicar permiso)"
                              : "Permanent option (extract once and grant capability)"}
                          </div>
                        )}
                        <div className="flex items-center gap-2.5">
                          <code className="code-mono min-w-0 flex-1 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#111113] px-3.5 py-2.5 text-[12.5px] text-zinc-200">
                            {diagnostic.command_hint}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopyCommand()}
                            className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-2.5 text-[13px]"
                          >
                            {copiedCmd ? (
                              <Check className="h-4 w-4 text-[#52B788]" />
                            ) : (
                              <Copy className="h-4 w-4 text-zinc-400" />
                            )}
                            <span>{isEs ? "Copiar" : "Copy"}</span>
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              </details>

              {/* Reset live session row */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="space-y-0.5">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {t.homeResetSession}
                  </div>
                  <div className="text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Pone a cero el temporizador, cofres y botín acumulado de la sesión actual."
                      : "Clears timer, chests, and accumulated loot for the current session."}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={captureBusy}
                  onClick={() => void handleResetSession()}
                  className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <RotateCcw className="h-4 w-4 text-zinc-400" />
                  <span>{t.homeResetSession}</span>
                </button>
              </div>
            </div>
          </section>

          {/* 2. PERFIL E IDIOMA */}
          <section id="settings-profile" className="py-8">
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-100">
              {isEs ? "Perfil e idioma" : "Profile & language"}
            </h3>

            <div className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {/* Avatar Row */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="flex items-center gap-4">
                  <PlayerAvatar
                    src={currentAvatar}
                    playerName={currentPlayerName}
                    frame={currentFrame}
                    size={56}
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="truncate text-[15px] font-semibold text-zinc-100">
                      {currentPlayerName ?? (isEs ? "Personaje" : "Character")}
                    </div>
                    <div className="text-[13.5px] text-zinc-400">
                      {isEs
                        ? "Marco oficial de Albion, retrato o foto propia."
                        : "Official Albion frame, portrait, or custom photo."}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onOpenAvatarPicker}
                  className="wl-btn-secondary rounded-lg px-4 py-2 text-[13.5px]"
                >
                  {isEs ? "Cambiar avatar" : "Change avatar"}
                </button>
              </div>

              {/* Language Segmented Switch */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="space-y-0.5">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {t.settingsLanguageTitle}
                  </div>
                  <div className="text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Idioma de la interfaz y nombres de objetos."
                      : "Interface language and item names."}
                  </div>
                </div>

                <div className="flex rounded-lg border border-white/[0.08] bg-[#111113] p-1">
                  <button
                    type="button"
                    onClick={() => onChangeLanguage("es")}
                    className={`rounded-md px-4 py-1.5 text-[13.5px] font-semibold transition-colors ${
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
                    className={`rounded-md px-4 py-1.5 text-[13.5px] font-semibold transition-colors ${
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
          <section id="settings-market" className="py-8">
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-100">
              {isEs ? "Datos de mercado" : "Market data"}
            </h3>

            <div className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="space-y-0.5">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {isEs ? "Catálogo de objetos" : "Item catalog"}
                  </div>
                  <div className="text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Sincroniza los nombres e iconos de objetos de Albion."
                      : "Sync Albion item names and icons."}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={syncingCatalog}
                  onClick={() => void handleRefreshCatalog()}
                  className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <RefreshCw
                    className={`h-4 w-4 text-zinc-400 ${syncingCatalog ? "animate-spin" : ""}`}
                  />
                  <span>
                    {isEs ? "Actualizar catálogo" : "Update catalog"}
                  </span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="space-y-0.5">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {isEs ? "Precios guardados" : "Saved prices"}
                  </div>
                  <div className="text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Borra los precios guardados para consultar cotizaciones nuevas."
                      : "Clear saved quotes to fetch fresh market prices."}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleClearPriceCache()}
                  className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <Trash2 className="h-4 w-4 text-zinc-400" />
                  <span>
                    {isEs ? "Borrar precios guardados" : "Clear saved prices"}
                  </span>
                </button>
              </div>
            </div>
          </section>

          {/* 4. OPCIONES AVANZADAS (Collapsed clean disclosure toggle) */}
          <section id="settings-advanced" className="py-6">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-4 py-2 text-left transition-colors hover:text-white"
            >
              <div className="space-y-0.5">
                <div className="font-display text-xl font-semibold tracking-tight text-zinc-100">
                  {isEs ? "Opciones avanzadas" : "Advanced options"}
                </div>
                <div className="text-[13.5px] text-zinc-400">
                  {isEs
                    ? "Adaptador de red, diagnóstico y vigencia de precios."
                    : "Network adapter, diagnostics, and saved price freshness."}
                </div>
              </div>
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#111113] text-zinc-400">
                <ChevronDown
                  className={`h-4 w-4 transition-transform duration-200 ${
                    advancedOpen ? "rotate-180" : ""
                  }`}
                />
              </span>
            </button>

            {advancedOpen && (
              <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {/* Network Adapter */}
                <div className="space-y-2.5 py-5">
                  <label className="block text-[15px] font-medium text-zinc-100">
                    {isEs ? "Adaptador de red" : "Network adapter"}
                  </label>
                  <div className="flex items-center gap-2.5">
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
                      className="wl-input flex-1 rounded-lg px-3.5 py-2 text-[13.5px]"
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
                      className="wl-btn-secondary rounded-lg p-2.5 text-zinc-300 hover:text-zinc-50"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Diagnostic Record */}
                <div className="space-y-3 py-5">
                  <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5">
                      <div className="text-[15px] font-medium text-zinc-100">
                        {isEs ? "Registro de diagnóstico" : "Diagnostic record"}
                      </div>
                      <div className="text-[13.5px] text-zinc-400">
                        {isEs
                          ? "Guarda un registro local útil si necesitas reportar un fallo."
                          : "Saves a local diagnostic record helpful when reporting an issue."}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-label={
                        isEs ? "Registro de diagnóstico" : "Diagnostic record"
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
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                        debugLogEnabled
                          ? "border-white/25 bg-zinc-100"
                          : "border-white/[0.14] bg-[#161619]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                          debugLogEnabled
                            ? "translate-x-5.5 bg-[#09090B]"
                            : "translate-x-1 bg-zinc-400"
                        }`}
                      />
                    </button>
                  </div>

                  {debugLogEnabled && listenerStatus?.debug_log_path && (
                    <div className="flex items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#111113] px-3.5 py-2.5 text-[12.5px] text-zinc-200">
                      <span className="code-mono flex-1 truncate">
                        {listenerStatus.debug_log_path}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyLogPath()}
                        className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
                      >
                        {copiedLogPath ? (
                          <Check className="h-3.5 w-3.5 text-[#52B788]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{isEs ? "Copiar ruta" : "Copy path"}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Saved Price Freshness & Counts */}
                <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                  <div className="space-y-0.5">
                    <div className="text-[15px] font-medium text-zinc-100">
                      {isEs
                        ? "Vigencia de precios guardados"
                        : "Saved price freshness"}
                    </div>
                    <div className="tabular-nums text-[13.5px] text-zinc-400">
                      {formatSilver(catalogStatus?.total_items ?? 0, language)}{" "}
                      {isEs ? "objetos" : "items"} ·{" "}
                      {formatSilver(cacheStats?.price_cache_rows ?? 0, language)}{" "}
                      {isEs ? "precios guardados" : "saved prices"}
                    </div>
                  </div>

                  <select
                    value={config.price_cache_ttl_secs}
                    aria-label={
                      isEs
                        ? "Vigencia de precios guardados"
                        : "Saved price freshness"
                    }
                    onChange={(e) =>
                      void handleCacheDurationChange(Number(e.target.value))
                    }
                    className="wl-input rounded-lg px-3.5 py-2 text-[13.5px]"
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

          {/* 5. GUÍA Y PRIVACIDAD */}
          <section id="settings-guide" className="py-8">
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-100">
              {isEs ? "Guía y privacidad" : "Guide & privacy"}
            </h3>

            <div className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {isEs ? "Guía de Windows" : "Windows Guide"}
                  </div>
                  <div className="text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Pasos para Npcap y reglas de Firewall en red local."
                      : "Npcap setup and local network Firewall steps."}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInfoDialog("windows")}
                  className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <Monitor className="h-4 w-4 text-zinc-400" />
                  <span>{isEs ? "Abrir guía" : "Open guide"}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-[15px] font-medium text-zinc-100">
                    {isEs
                      ? "Privacidad y Cumplimiento ToS"
                      : "Privacy & ToS Compliance"}
                  </div>
                  <div className="text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Tus datos se guardan en tu equipo y la lectura del juego es estrictamente de solo lectura."
                      : "Your data is stored locally on your PC and game reading is strictly read-only."}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInfoDialog("privacy")}
                  className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <ShieldCheck className="h-4 w-4 text-zinc-400" />
                  <span>{isEs ? "Ver detalles" : "View details"}</span>
                </button>
              </div>
            </div>
          </section>

          {/* 6. DONACIONES / MURO DE APOYO (Read-Only) */}
          <section id="settings-donations" className="py-8">
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-100">
              {isEs ? "Donaciones" : "Donations"}
            </h3>

            <div className="mt-4 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]">
              {/* Crisp 2-Line Voluntary Non-RMT Notice + Prominent Personal Discord Copy */}
              <div className="space-y-4 border-b border-white/[0.08] p-5 sm:p-6">
                <div className="space-y-1 text-[13.5px] leading-snug">
                  <p className="text-zinc-200">
                    {isEs
                      ? "Pandora es 100% gratuita, sin funciones de pago ni ventajas especiales."
                      : "Pandora is 100% free, with no paid features or special perks."}
                  </p>
                  <p className="text-zinc-400">
                    {isEs
                      ? "Todo apoyo es voluntario y solo mediante trato de objetos dentro del juego, nunca RMT."
                      : "All support is voluntary and strictly via in-game item trade, never RMT."}
                  </p>
                </div>

                {/* Personal Discord Contact + 1-Click Copy */}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#D4B475]/25 bg-[#0D0D10] px-4 py-3.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[15px]">
                      <span className="inline-flex items-center gap-2 rounded border border-[#D4B475]/25 bg-[#111113] px-2.5 py-0.5 text-[14px] font-semibold text-zinc-100">
                        <MessageCircle className="h-3.5 w-3.5 text-[#D4B475]" />
                        <span>{personalDiscord}</span>
                      </span>
                      <span className="text-[12.5px] font-medium text-zinc-500">
                        Discord
                      </span>
                    </div>
                    <div className="text-[12.5px] text-zinc-400">
                      {isEs
                        ? `Coordina el trato de objetos por Discord · Personaje: ${supportersData.recipient} (${supportersData.server})`
                        : `Coordinate item trade on Discord · Character: ${supportersData.recipient} (${supportersData.server})`}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCopyPersonalDiscord()}
                    className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-[13.5px] font-semibold transition-colors ${
                      copiedDiscord
                        ? "border-[#52B788]/35 bg-[#52B788]/12 text-[#52B788]"
                        : "border-[#D4B475]/35 bg-[#D4B475]/10 text-[#D4B475] hover:border-[#D4B475]/55 hover:bg-[#D4B475]/16"
                    }`}
                  >
                    {copiedDiscord ? (
                      <>
                        <Check className="h-4 w-4" />
                        <span>
                          {isEs ? "Discord copiado" : "Discord copied"}
                        </span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4" />
                        <span>
                          {isEs ? "Copiar Discord" : "Copy Discord"}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Read-Only Muro de apoyo */}
              <div className="space-y-4 p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Heart className="h-4 w-4 text-[#D4B475]" />
                    <h4 className="text-[15px] font-semibold tracking-tight text-zinc-100">
                      {isEs ? "Muro de apoyo" : "Supporters wall"}
                    </h4>
                  </div>

                  {sortedSupporters.length > 0 && (
                    <div className="tabular-nums flex items-center gap-2 text-[13px] text-zinc-400">
                      <span>
                        {sortedSupporters.length}{" "}
                        {sortedSupporters.length === 1
                          ? isEs
                            ? "colaborador"
                            : "supporter"
                          : isEs
                            ? "colaboradores"
                            : "supporters"}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="font-semibold text-[#D4B475]">
                        {formatSupporterSilver(totalSupportedSilver, language)}
                      </span>
                    </div>
                  )}
                </div>

                {sortedSupporters.length === 0 ? (
                  <div className="rounded-lg border border-white/[0.06] bg-[#0D0D10] px-5 py-6 text-center text-[13.5px] text-zinc-400">
                    {isEs
                      ? "Aún no hay donaciones registradas · Quienes apoyen con objetos en el juego aparecerán aquí."
                      : "No donations recorded yet · Supporters who gift items in-game will appear here."}
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#0D0D10]">
                    {sortedSupporters.map((entry, idx) => {
                      const subtitleParts = [entry.item, entry.server].filter(
                        (part): part is string => Boolean(part),
                      );
                      return (
                        <div
                          key={`${entry.name}-${idx}`}
                          className="flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.02]"
                        >
                          <div className="flex min-w-0 items-center gap-3.5">
                            <span
                              className={`tabular-nums w-8 shrink-0 text-[13.5px] font-semibold ${
                                idx === 0
                                  ? "text-[#D4B475]"
                                  : "text-zinc-500"
                              }`}
                            >
                              #{idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[15px] font-semibold text-zinc-100">
                                {entry.name}
                              </div>
                              {subtitleParts.length > 0 && (
                                <div className="mt-0.5 truncate text-[13px] text-zinc-400">
                                  {subtitleParts.join(" · ")}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="font-display tabular-nums shrink-0 text-right text-[15px] font-semibold text-[#D4B475]">
                            {formatSupporterSilver(entry.silver, language)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* 7. ACERCA DE PANDORA (Closing Signature Showcase) */}
          <section id="settings-about" className="pt-8">
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-100">
              {isEs ? "Acerca de Pandora" : "About Pandora"}
            </h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-400">
              {isEs
                ? "Información de versión, código abierto y comunidad de Pandora."
                : "Version information, open-source repository, and Pandora community."}
            </p>

            {/* Bold 2-Column Showcase Card with Prominent Signature GIF */}
            <div className="mt-5 flex flex-col justify-between gap-6 rounded-xl border border-white/[0.08] bg-[#111113] p-6 lg:flex-row lg:items-center">
              <div className="min-w-0 flex-1 space-y-4">
                <div className="flex items-center gap-3.5">
                  <PandoraShieldMark size={48} />
                  <div className="min-w-0">
                    <div className="font-display text-2xl font-semibold leading-tight tracking-tight text-white">
                      Pandora
                    </div>
                    <div className="mt-0.5 text-[13px] font-medium text-zinc-400">
                      {isEs ? "Versión 1.0 · GPL-3.0" : "Version 1.0 · GPL-3.0"}
                    </div>
                  </div>
                </div>

                <p className="max-w-lg text-[13.5px] leading-relaxed text-zinc-400">
                  {isEs
                    ? "Compañero de escritorio gratuito y de código abierto para Albion Online. No afiliado a Sandbox Interactive GmbH."
                    : "Free and open-source desktop companion for Albion Online. Not affiliated with Sandbox Interactive GmbH."}
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => void api.openExternalUrl(GITHUB_REPO_URL)}
                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                  >
                    <span>
                      {isEs ? "Repositorio GitHub" : "GitHub Repository"}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
                  </button>

                  {communityDiscordUrl.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        void api.openExternalUrl(communityDiscordUrl)
                      }
                      className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                    >
                      <MessageCircle className="h-4 w-4 text-zinc-400" />
                      <span>
                        {isEs ? "Discord de la comunidad" : "Community Discord"}
                      </span>
                      <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
                    </button>
                  )}
                </div>
              </div>

              <div className="shrink-0">
                <img
                  src="/assets/footer-art.gif"
                  alt={isEs ? "Hasta la próxima aventura" : "See you in Albion"}
                  draggable={false}
                  className="aspect-[16/10] w-full rounded-xl border border-white/10 bg-[#09090B] object-cover object-center sm:w-[280px] xl:w-[340px]"
                />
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
