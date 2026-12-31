import {
    Check,
    ChevronDown,
    Copy,
    ExternalLink,
    MessageCircle,
    Monitor,
    RefreshCw,
    ShieldCheck,
    Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { version } from "../../package.json";
import { EnduranceInfoDialog, GITHUB_REPO_URL, type EnduranceInfoDialogKind } from "../components/AppFooter";
import { UpdateDialog, type UpdateControls } from "../components/AppUpdates";
import { AstraToggle } from "../components/AstraToggle";
import { BannerArt, CardArt } from "../components/BannerArt";
import { EndSessionButton } from "../components/CombatLootSession";
import { GlassSelect } from "../components/GlassSelect";
import { GuidesCenterModal } from "../components/GuidesCenterModal";
import { EnduranceShieldMark } from "../components/TopNav";
import type { BannerFrame } from "../lib/bannerCatalog";
import { formatSilver, TEXT, UPDATE_PREVIEW_TEXT } from "../lib/i18n";
import { subscribeListenerStatus } from "../lib/session";
import {
    COMMUNITY_DISCORD_URL,
    formatExactSupporterSilver,
    formatSupporterSilver,
    getSortedSupporters,
    getTotalSilver,
} from "../lib/supporters";
import { api, copyToClipboard } from "../lib/tauri";
import { useBrowserLink } from "../lib/useBrowserLink";
import { DESKTOP_RELEASES_URL, isTauriRuntime } from "../lib/webAdapter.ts";
import type {
    AppConfig,
    CacheStats,
    CatalogStatus,
    Language,
    ListenerStatusPayload,
    NetworkAdapterInfo,
    PermissionDiagnostic,
    PlayerProfileSnapshot,
} from "../types/endurance";

export const AMBIENT_THEMES = [
    { id: "cover", es: "Igual que mi portada", en: "Match my cover", src: null },
    { id: "keepers", es: "Furia de los Guardianes", en: "Fury of the Keepers", src: "/assets/banners/banner-35.jpg" },
    { id: "crypt", es: "Cripta No-Muerta", en: "Undead Crypt", src: "/assets/banners/banner-38.jpg" },
    {
        id: "hellgate",
        es: "Fuego de Hellgate",
        en: "Hellgate Fire",
        src: "/assets/banners/wallpaper-hellgate-lava.jpg",
    },
] as const;

export type AmbientTheme = (typeof AMBIENT_THEMES)[number];

interface SettingsViewProps {
    updates: UpdateControls;
    ambient: AmbientTheme;
    cover: { src: string; frame: BannerFrame };
    onAmbientChange: (theme: AmbientTheme) => void;
    config: AppConfig;
    playerSnapshot?: PlayerProfileSnapshot | null;
    openCaptureGuideNonce?: number;
    onChangeLanguage: (lang: Language) => void;
    onSaveConfig: (next: AppConfig) => Promise<void>;
    onCaptureSaved: (patch: Pick<AppConfig, "live_capture_enabled" | "capture_adapter" | "capture_debug_log">) => void;
    onNotify: (msg: string) => void;
}

function PreviewUpdateButton({ language }: { language: Language }) {
    const [open, setOpen] = useState(false);
    const copy = UPDATE_PREVIEW_TEXT[language];
    return (
        <>
            <button type="button" className="text-xs text-zinc-400 hover:text-ice" onClick={() => setOpen(true)}>
                {copy.button}
            </button>
            {open && (
                <UpdateDialog
                    preview
                    language={language}
                    update={{
                        version: "0.9.1-preview",
                        url: "",
                        highlights: copy.highlights,
                    }}
                    onClose={() => setOpen(false)}
                    onNotify={() => {}}
                />
            )}
        </>
    );
}

function DesktopOnlyNotice({ language }: { language: Language }) {
    const isEs = language === "es";
    return (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.10] bg-white/[0.035] px-4 py-4">
            <p className="text-[13.5px] leading-relaxed text-zinc-300">
                {isEs
                    ? "La captura en tiempo real y el acceso a la red del juego están disponibles solo en la app de escritorio."
                    : "Live capture and game-network access are available only in the desktop app."}
            </p>
            <a
                href={DESKTOP_RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-2 rounded-md border border-white/[0.14] bg-white/[0.07] px-3 py-2 text-[12.5px] font-medium text-white hover:bg-white/[0.12]"
            >
                <ExternalLink className="size-3.5" />
                {isEs ? "Descargar app" : "Download app"}
            </a>
        </div>
    );
}

function ExternalLinkButton({
    url,
    label,
    isEs,
    primary,
    discord,
    onNotify,
}: {
    url: string;
    label: string;
    isEs: boolean;
    primary?: boolean;
    discord?: boolean;
    onNotify?: (msg: string) => void;
}) {
    const language = isEs ? "es" : "en";
    const { busy: opening, open: handleClick } = useBrowserLink(url, language, onNotify);

    return (
        <button
            type="button"
            disabled={opening}
            onClick={() => void handleClick()}
            className={`${
                primary
                    ? "endurance-press endurance-sunlight-active relative border border-white/[0.24] bg-white/[0.12] font-semibold text-white hover:border-white/[0.34] hover:bg-white/[0.18]"
                    : "wl-btn-secondary"
            } inline-flex items-center gap-2 rounded-lg px-4.5 py-2.5 text-[14px] disabled:opacity-55`}
        >
            {discord && <MessageCircle className="size-4 text-current" />}
            <span className="grid" aria-live="polite">
                <span className={opening ? "invisible col-start-1 row-start-1" : ""}>{label}</span>
                {opening && <span className="col-start-1 row-start-1">{TEXT[language].browserOpening}</span>}
            </span>
            <ExternalLink className="size-3.5" />
        </button>
    );
}

const CACHE_DURATIONS = [
    { secs: 300, labelEs: "5 minutos", labelEn: "5 minutes" },
    { secs: 900, labelEs: "15 minutos", labelEn: "15 minutes" },
    { secs: 1800, labelEs: "30 minutos", labelEn: "30 minutes" },
    { secs: 3600, labelEs: "60 minutos", labelEn: "60 minutes" },
] as const;

type SettingsAnchor = "ambient" | "detection" | "profile" | "market" | "advanced" | "guide" | "donations" | "about";

export function SettingsView({
    updates,
    ambient,
    cover,
    onAmbientChange,
    config,
    playerSnapshot = null,
    openCaptureGuideNonce = 0,
    onChangeLanguage,
    onSaveConfig,
    onCaptureSaved,
    onNotify,
}: SettingsViewProps) {
    const language = config.language;
    const isEs = language === "es";
    const isTauri = isTauriRuntime();
    const t = TEXT[language];

    const currentPlayerName = playerSnapshot?.name ?? config.player_name ?? null;

    const [activeAnchor, setActiveAnchor] = useState<SettingsAnchor>("ambient");
    const [infoDialog, setInfoDialog] = useState<EnduranceInfoDialogKind | null>(null);
    const [guidesOpen, setGuidesOpen] = useState(false);
    const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
    const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null);
    const [clearing, setClearing] = useState(false);
    const [syncingCatalog, setSyncingCatalog] = useState(false);

    // Live detection state
    const [listenerStatus, setListenerStatus] = useState<ListenerStatusPayload | null>(null);
    const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
    const [diagnostic, setDiagnostic] = useState<PermissionDiagnostic | null>(null);
    const [showSetupGuide, setShowSetupGuide] = useState(openCaptureGuideNonce > 0);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
    const statusRevision = useRef(0);
    const captureRequest = useRef(0);
    const statsRequest = useRef(0);
    const catalogRevision = useRef(0);
    const changingCapture = useRef(false);
    const refreshingCatalog = useRef(false);
    const clearingCache = useRef(false);
    const copying = useRef(false);
    const [authorizingCapture, setAuthorizingCapture] = useState(false);
    const captureBusy = pendingEnabled !== null || authorizingCapture;
    const [captureFeedback, setCaptureFeedback] = useState<string | null>(null);
    const [copied, setCopied] = useState<"command" | "path" | null>(null);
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

    // Read-only Community Support / Supporters showcase driven by src/lib/supporters.ts
    const sortedSupporters = useMemo(() => getSortedSupporters(), []);
    const totalSilver = useMemo(() => getTotalSilver(), []);

    const liveEnabled = pendingEnabled ?? listenerStatus?.enabled ?? config.live_capture_enabled ?? true;
    const selectedAdapter = config.capture_adapter ?? "auto";
    const debugLogEnabled = listenerStatus?.debug_log_enabled ?? config.capture_debug_log ?? false;

    const loadStats = useCallback(async () => {
        const request = ++statsRequest.current;
        const revision = catalogRevision.current;
        try {
            const [stats, cat] = await Promise.all([api.getCacheStats(), api.getMarketCatalogStatus()]);
            if (request !== statsRequest.current) return;
            setCacheStats(stats);
            if (revision === catalogRevision.current && !refreshingCatalog.current) setCatalogStatus(cat);
        } catch {
            /* ignore outside Tauri */
        }
    }, []);

    const loadCaptureInfo = useCallback(async () => {
        const request = ++captureRequest.current;
        const revision = statusRevision.current;
        try {
            const [st, list, diag] = await Promise.all([
                api.getListenerStatus(),
                api.listNetworkAdapters(),
                api.getCaptureDiagnostic(),
            ]);
            if (request !== captureRequest.current) return;
            setAdapters(list);
            // Adapter enumeration may outlive a toggle or a newer listener event.
            if (revision !== statusRevision.current) return;
            setListenerStatus(st);
            setDiagnostic(st.diagnostic ?? diag);
        } catch {
            /* ignore outside Tauri */
        }
    }, []);

    useEffect(() => {
        if (!isTauri) return;
        void loadStats();
        void loadCaptureInfo();

        let active = true;
        let unlisten = () => {};
        void subscribeListenerStatus(next => {
            if (!active) return;
            statusRevision.current++;
            setListenerStatus(next);
            if (next.diagnostic) {
                setDiagnostic(next.diagnostic);
            }
            if (next.state === "waiting" || next.state === "connected") {
                setCaptureFeedback(null);
            }
        })
            .then(fn => {
                if (!active) {
                    fn();
                } else {
                    unlisten = fn;
                }
            })
            .catch(() => {});

        return () => {
            active = false;
            captureRequest.current++;
            statsRequest.current++;
            statusRevision.current++;
            unlisten();
        };
    }, [isTauri, loadStats, loadCaptureInfo]);

    async function applyCaptureUpdate(next: { enabled: boolean; adapterId: string | null; debugLogEnabled: boolean }) {
        if (changingCapture.current) return;
        changingCapture.current = true;
        setPendingEnabled(next.enabled);
        const revision = ++statusRevision.current;
        try {
            const updated = await api.configureLiveCapture({
                enabled: next.enabled,
                adapter_id: next.adapterId,
                debug_log_enabled: next.debugLogEnabled,
            });
            if (revision === statusRevision.current) {
                statusRevision.current++;
                setListenerStatus(updated);
                if (updated.diagnostic) setDiagnostic(updated.diagnostic);
            }
            // The capture command already persisted these fields in SQLite.
            onCaptureSaved({
                live_capture_enabled: next.enabled,
                capture_adapter: next.adapterId,
                capture_debug_log: next.debugLogEnabled,
            });
        } catch {
            onNotify(isEs ? "No se pudo guardar la configuración de detección." : "Could not save detection settings.");
        } finally {
            changingCapture.current = false;
            setPendingEnabled(null);
        }
    }

    async function handleAuthorizeCapture() {
        if (changingCapture.current) return;
        changingCapture.current = true;
        const revision = ++statusRevision.current;
        setAuthorizingCapture(true);
        setCaptureFeedback(null);
        try {
            const updated = await api.authorizeLiveCapture();
            if (revision === statusRevision.current) {
                setListenerStatus(updated);
                if (updated.diagnostic) setDiagnostic(updated.diagnostic);
            }
            onCaptureSaved({
                live_capture_enabled: updated.enabled,
                capture_adapter: config.capture_adapter ?? null,
                capture_debug_log: config.capture_debug_log ?? false,
            });
            await loadCaptureInfo();
            if (updated.state === "waiting" || updated.state === "connected") {
                setShowSetupGuide(false);
                onNotify(isEs ? "Detección en vivo activada." : "Live detection enabled.");
            } else if (updated.error_message) {
                setCaptureFeedback(isEs ? "Revisa los permisos de Endurance." : "Check Endurance’s permissions.");
            }
        } catch {
            setCaptureFeedback(
                isEs
                    ? "No se pudo completar la autorización. Vuelve a intentarlo."
                    : "Authorization failed. Please try again.",
            );
            await loadCaptureInfo();
        } finally {
            changingCapture.current = false;
            setAuthorizingCapture(false);
        }
    }

    async function copyDiagnostic(kind: "command" | "path") {
        const value = kind === "command" ? diagnostic?.command_hint : listenerStatus?.debug_log_path;
        if (!value || copying.current) return;
        copying.current = true;
        try {
            if (!(await copyToClipboard(value))) return;
            setCopied(kind);
            onNotify(t.copied);
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
            copyTimerRef.current = setTimeout(() => setCopied(null), 1800);
        } finally {
            copying.current = false;
        }
    }

    async function handleClearPriceCache() {
        if (clearingCache.current) return;
        clearingCache.current = true;
        setClearing(true);
        try {
            const removed = await api.clearPriceCache();
            await loadStats();
            onNotify(isEs ? `Precios guardados borrados (${removed}).` : `Saved prices cleared (${removed}).`);
        } catch {
            onNotify(isEs ? "No se pudieron borrar los precios." : "Could not clear prices.");
        } finally {
            clearingCache.current = false;
            setClearing(false);
        }
    }

    async function handleRefreshCatalog() {
        if (refreshingCatalog.current) return;
        refreshingCatalog.current = true;
        setSyncingCatalog(true);
        try {
            const st = await api.ensureMarketCatalog(true);
            setCatalogStatus(st);
            onNotify(
                st.warning
                    ? isEs
                        ? "No se pudo actualizar todo el catálogo."
                        : "Some items could not be updated."
                    : isEs
                      ? `Catálogo actualizado (${formatSilver(st.total_items, language)}).`
                      : `Catalog updated (${formatSilver(st.total_items, language)}).`,
            );
        } catch {
            onNotify(isEs ? "No se pudo actualizar el catálogo." : "Could not update the catalog.");
        } finally {
            catalogRevision.current++;
            refreshingCatalog.current = false;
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
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el?.scrollIntoView({ behavior: reduceMotion ? "instant" : "smooth", block: "start" });
    }

    const connState = listenerStatus?.state ?? (liveEnabled ? "waiting" : "disabled");
    const needsSetup =
        connState === "permission_required" || connState === "error" || Boolean(diagnostic?.needs_permission);

    const statusMeta =
        connState === "connected"
            ? {
                  label: isEs ? "Conectado" : "Connected",
                  dotCls: "bg-ice",
                  textCls: "text-white",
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
                      textCls: "text-zinc-300",
                  }
                : {
                      label: isEs ? "Esperando a Albion" : "Waiting for Albion",
                      dotCls: "bg-zinc-300",
                      textCls: "text-zinc-200",
                  };

    const ambientLabel = isEs ? "Fondo y ambiente" : "Background and atmosphere";
    const navAnchors: { id: SettingsAnchor; label: string }[] = [
        { id: "ambient", label: ambientLabel },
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
        { id: "donations", label: isEs ? "Apoyar a Endurance" : "Support Endurance" },
        { id: "about", label: isEs ? "Acerca de Endurance" : "About Endurance" },
    ];

    return (
        <div className="mx-auto w-full max-w-[1464px] tabular-nums pt-3 pb-8">
            <div className="grid grid-cols-1 gap-8 md:grid-cols-[256px_minmax(0,1fr)] xl:gap-12">
                {/* Left Sticky Section Navigation */}
                <aside className="min-w-0">
                    <div className="mb-3.5 hidden px-3.5 text-[12.5px] font-semibold tracking-tight text-zinc-300 md:block">
                        {t.settingsTitle}
                    </div>
                    <nav
                        aria-label={t.settingsTitle}
                        className="endurance-glass flex gap-1.5 overflow-x-auto rounded-2xl p-2.5 md:sticky md:top-5 md:flex-col md:gap-1"
                    >
                        {navAnchors.map(item => {
                            const active = activeAnchor === item.id;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    aria-current={active ? "location" : undefined}
                                    onClick={() => scrollToSection(item.id)}
                                    className={`endurance-press endurance-sunlight-hover relative whitespace-nowrap rounded-lg border px-3.5 py-2.5 text-left text-[14px] ${
                                        active
                                            ? "border-white/[0.20] bg-white/[0.10] font-semibold text-ice"
                                            : "border-transparent font-medium text-zinc-300 hover:bg-white/[0.05] hover:text-white"
                                    }`}
                                >
                                    <span
                                        aria-hidden="true"
                                        className="wl-slide absolute top-2 bottom-2 left-0 hidden w-[2px] rounded-full bg-ice md:block"
                                        style={{ transform: active ? "scaleY(1)" : "scaleY(0)" }}
                                    />
                                    {item.label}
                                </button>
                            );
                        })}
                    </nav>
                </aside>

                {/* Right Bounded Content Column (max-w-[1160px]) */}
                <div className="endurance-glass min-w-0 max-w-[1160px] divide-y divide-white/10 rounded-2xl p-6 sm:p-8 xl:p-10">
                    <section id="settings-ambient" className="pb-9" aria-labelledby="ambient-title">
                        <h3
                            id="ambient-title"
                            className="font-display text-[22px] font-semibold tracking-tight text-white xl:text-[25px]"
                        >
                            {ambientLabel}
                        </h3>
                        <p className="mt-1.5 text-[14px] leading-relaxed text-zinc-300">
                            {isEs
                                ? "Elige el paisaje que ilumina las vistas de Endurance."
                                : "Choose the landscape backdrop displayed across Endurance."}
                        </p>
                        <div className="mt-5 grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                            {AMBIENT_THEMES.map(theme => (
                                <button
                                    key={theme.id}
                                    type="button"
                                    aria-pressed={theme.id === ambient.id}
                                    onClick={() => onAmbientChange(theme)}
                                    className="endurance-press endurance-sunlight-hover group relative overflow-hidden rounded-xl border border-white/15 bg-white/5 text-left hover:border-white/35 aria-pressed:border-white/40 aria-pressed:bg-white/[0.10]"
                                >
                                    <span className="relative block aspect-[16/9] overflow-hidden">
                                        {theme.id === "cover" ? <BannerArt {...cover} /> : <CardArt src={theme.src} />}
                                    </span>
                                    <span className="relative flex min-h-12 items-center justify-between gap-1.5 px-3 py-2 text-[12.5px] font-semibold text-white">
                                        {theme[language]}
                                        {theme.id === ambient.id && (
                                            <Check
                                                aria-hidden
                                                className="endurance-swap size-4 shrink-0 text-zinc-100"
                                            />
                                        )}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </section>

                    {/* 1. DETECCIÓN EN VIVO */}
                    <section id="settings-detection" className="py-9">
                        {isTauri ? (
                            <>
                                <h3 className="font-display text-[22px] font-semibold tracking-tight text-white xl:text-[25px]">
                                    {isEs ? "Detección en vivo" : "Live detection"}
                                </h3>
                                <p className="mt-1.5 text-[14px] leading-relaxed text-zinc-300">
                                    {isEs
                                        ? "Registra tus mazmorras, botín y combates mientras juegas."
                                        : "Automatic live reading to track dungeons, loot, and combat."}
                                </p>

                                <div className="mt-6 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                                    {/* Status + Enable / Toggle */}
                                    <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                        <div className="space-y-1">
                                            <div className="text-[15.5px] font-medium text-white">
                                                {isEs ? "Estado de conexión" : "Connection status"}
                                            </div>
                                            <div className="flex items-center gap-2 text-[13.5px]">
                                                <span
                                                    className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dotCls}`}
                                                />
                                                <span className={statusMeta.textCls}>{statusMeta.label}</span>
                                            </div>
                                            <p className="text-xs text-zinc-400">{t.captureAutoStartHint}</p>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-3.5">
                                            {needsSetup && (
                                                <button
                                                    type="button"
                                                    onClick={() => setShowSetupGuide(prev => !prev)}
                                                    className="wl-btn-secondary rounded-lg px-4 py-2 text-[13.5px]"
                                                >
                                                    {isEs ? "Activar detección" : "Enable detection"}
                                                </button>
                                            )}

                                            <AstraToggle
                                                checked={liveEnabled}
                                                disabled={captureBusy}
                                                busy={captureBusy}
                                                ariaLabel={isEs ? "Detección en vivo" : "Live detection"}
                                                onChange={() =>
                                                    void applyCaptureUpdate({
                                                        enabled: !liveEnabled,
                                                        adapterId: selectedAdapter === "auto" ? null : selectedAdapter,
                                                        debugLogEnabled,
                                                    })
                                                }
                                            />
                                        </div>
                                    </div>

                                    {/* Inline calm setup guide when user clicks Activar detección */}
                                    {needsSetup && showSetupGuide && (
                                        <div className="space-y-3.5 py-5 text-[13.5px] text-zinc-300">
                                            <p className="leading-relaxed text-zinc-300">
                                                {diagnostic?.os === "windows" && diagnostic.action_url
                                                    ? isEs
                                                        ? "Instala Npcap para que Endurance pueda detectar tu partida. Después, vuelve a comprobar la conexión."
                                                        : "Install Npcap so Endurance can detect your game, then check the connection again."
                                                    : isEs
                                                      ? "Permite que Endurance lea la actividad de red de Albion y vuelve a comprobar la conexión."
                                                      : "Allow Endurance to read Albion’s network activity and check the connection again."}
                                            </p>

                                            {/* Actionable OS-specific primary action */}
                                            <div className="flex flex-wrap items-center gap-2.5">
                                                {diagnostic?.os === "linux" && diagnostic.can_elevate_now && (
                                                    <button
                                                        type="button"
                                                        disabled={captureBusy}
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
                                                    <ExternalLinkButton
                                                        primary
                                                        isEs={isEs}
                                                        url={diagnostic.action_url}
                                                        label={
                                                            isEs
                                                                ? "Descargar Npcap (npcap.com)"
                                                                : "Download Npcap (npcap.com)"
                                                        }
                                                        onNotify={onNotify}
                                                    />
                                                )}

                                                {diagnostic?.os === "windows" && (
                                                    <button
                                                        type="button"
                                                        disabled={captureBusy}
                                                        onClick={() => void handleAuthorizeCapture()}
                                                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
                                                    >
                                                        <RefreshCw
                                                            className={`h-3.5 w-3.5 text-zinc-300 ${authorizingCapture ? "animate-spin" : ""}`}
                                                        />
                                                        <span>{isEs ? "Comprobar de nuevo" : "Check again"}</span>
                                                    </button>
                                                )}
                                            </div>

                                            {captureFeedback && (
                                                <div
                                                    role="status"
                                                    className="rounded-lg border border-white/10 bg-white/[0.06] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-zinc-200"
                                                >
                                                    {captureFeedback}
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    <details className="py-4">
                                        <summary className="cursor-pointer text-[13.5px] font-medium text-zinc-300 hover:text-white">
                                            {isEs ? "Diagnóstico" : "Diagnostics"}
                                        </summary>
                                        <div className="mt-3 space-y-4">
                                            <dl className="flex flex-wrap gap-x-8 gap-y-2 text-[13px] text-zinc-300">
                                                {[
                                                    [
                                                        isEs ? "Mensajes recibidos" : "Messages received",
                                                        listenerStatus?.packets_seen,
                                                    ],
                                                    [
                                                        isEs ? "Eventos de juego" : "Game events",
                                                        listenerStatus?.events_decoded,
                                                    ],
                                                    [
                                                        isEs ? "Eventos de botín" : "Loot events",
                                                        listenerStatus?.loot_events,
                                                    ],
                                                ].map(([label, count]) => (
                                                    <div key={label} className="flex items-center gap-2">
                                                        <dt>{label}</dt>
                                                        <dd className="font-medium tabular-nums text-white">
                                                            {(count ?? 0).toLocaleString(isEs ? "es-ES" : "en-US")}
                                                        </dd>
                                                    </div>
                                                ))}
                                            </dl>
                                            {diagnostic?.command_hint &&
                                                !diagnostic.command_hint.startsWith("https://") && (
                                                    <div className="space-y-1.5">
                                                        {diagnostic.is_appimage && (
                                                            <div className="text-[12px] font-medium text-zinc-300">
                                                                {isEs ? "Permiso permanente" : "Permanent permission"}
                                                            </div>
                                                        )}
                                                        <div className="flex items-center gap-2.5">
                                                            <span className="flex-1 text-[13px] text-zinc-300">
                                                                {diagnostic.os === "linux"
                                                                    ? t.linuxCommandHelp
                                                                    : isEs
                                                                      ? "Autorización manual"
                                                                      : "Manual authorization"}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => void copyDiagnostic("command")}
                                                                className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-2.5 text-[13px]"
                                                            >
                                                                {copied === "command" ? (
                                                                    <Check className="h-4 w-4 text-white" />
                                                                ) : (
                                                                    <Copy className="h-4 w-4 text-zinc-300" />
                                                                )}
                                                                <span>{isEs ? "Copiar comando" : "Copy command"}</span>
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                        </div>
                                    </details>

                                    {/* Reset live session row */}
                                    <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                        <div className="space-y-0.5">
                                            <div className="text-[15px] font-medium text-white">
                                                {isEs ? "Terminar sesión" : "End session"}
                                            </div>
                                            <div className="text-[13.5px] text-zinc-300">
                                                {isEs
                                                    ? "Pone a cero el temporizador, cofres y botín acumulado de la sesión actual."
                                                    : "Clears timer, chests, and accumulated loot for the current session."}
                                            </div>
                                        </div>
                                        <EndSessionButton
                                            language={language}
                                            disabled={captureBusy}
                                            onNotify={onNotify}
                                            onEnded={snapshot => setListenerStatus(snapshot.listener_status)}
                                        />
                                    </div>
                                </div>
                            </>
                        ) : (
                            <DesktopOnlyNotice language={language} />
                        )}
                    </section>

                    {/* 2. PERFIL E IDIOMA */}
                    <section id="settings-profile" className="py-9">
                        <h3 className="font-display text-[22px] font-semibold tracking-tight text-white xl:text-[25px]">
                            {isEs ? "Perfil e idioma" : "Profile & language"}
                        </h3>
                        {currentPlayerName && (
                            <p className="mt-1.5 text-[13.5px] text-zinc-300">
                                {currentPlayerName}
                                {playerSnapshot?.guild_name ? ` · ${playerSnapshot.guild_name}` : ""}
                            </p>
                        )}

                        <div className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                            {/* Language Segmented Switch */}
                            <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                <div className="space-y-0.5">
                                    <div className="text-[15px] font-medium text-white">{t.settingsLanguageTitle}</div>
                                    <div className="text-[13.5px] text-zinc-300">
                                        {isEs
                                            ? "Idioma de la interfaz y nombres de objetos."
                                            : "Interface language and item names."}
                                    </div>
                                </div>

                                <div className="flex rounded-lg border border-white/[0.08] bg-surface p-1">
                                    <button
                                        type="button"
                                        onClick={() => onChangeLanguage("es")}
                                        className={`rounded-md px-4 py-1.5 text-[13.5px] font-semibold transition-colors ${
                                            language === "es"
                                                ? "bg-ice text-zinc-950"
                                                : "text-zinc-300 hover:text-white"
                                        }`}
                                    >
                                        Español
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => onChangeLanguage("en")}
                                        className={`rounded-md px-4 py-1.5 text-[13.5px] font-semibold transition-colors ${
                                            language === "en"
                                                ? "bg-ice text-zinc-950"
                                                : "text-zinc-300 hover:text-white"
                                        }`}
                                    >
                                        English
                                    </button>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* 3. DATOS DE MERCADO */}
                    <section id="settings-market" className="py-9">
                        <h3 className="font-display text-[22px] font-semibold tracking-tight text-white xl:text-[25px]">
                            {isEs ? "Datos de mercado" : "Market data"}
                        </h3>

                        <div className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                            <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                <div className="space-y-0.5">
                                    <div className="text-[15px] font-medium text-white">
                                        {isEs ? "Catálogo de objetos" : "Item catalog"}
                                    </div>
                                    <div className="text-[13.5px] text-zinc-300">
                                        {isEs
                                            ? "Sincroniza los nombres e iconos de objetos de Albion."
                                            : "Sync Albion item names and icons."}
                                    </div>
                                </div>

                                {isTauri ? (
                                    <button
                                        type="button"
                                        disabled={syncingCatalog}
                                        onClick={() => void handleRefreshCatalog()}
                                        className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                                    >
                                        <RefreshCw
                                            className={`h-4 w-4 text-zinc-300 ${syncingCatalog ? "animate-spin" : ""}`}
                                        />
                                        <span>{isEs ? "Actualizar catálogo" : "Update catalog"}</span>
                                    </button>
                                ) : (
                                    <span className="text-[12.5px] text-zinc-400">
                                        {isEs
                                            ? "Precios en vivo disponibles en web"
                                            : "Live prices are available on the web"}
                                    </span>
                                )}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                <div className="space-y-0.5">
                                    <div className="text-[15px] font-medium text-white">
                                        {isEs ? "Precios guardados" : "Saved prices"}
                                    </div>
                                    <div className="text-[13.5px] text-zinc-300">
                                        {isEs
                                            ? "Borra los precios guardados para consultar cotizaciones nuevas."
                                            : "Clear saved quotes to fetch fresh market prices."}
                                    </div>
                                </div>

                                {isTauri ? (
                                    <button
                                        type="button"
                                        disabled={clearing}
                                        onClick={() => void handleClearPriceCache()}
                                        className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                                    >
                                        <Trash2 className="h-4 w-4 text-zinc-300" />
                                        <span>{isEs ? "Borrar precios guardados" : "Clear saved prices"}</span>
                                    </button>
                                ) : (
                                    <span className="text-[12.5px] text-zinc-400">
                                        {isEs ? "Sin caché local en web" : "No local cache in web"}
                                    </span>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* 4. OPCIONES AVANZADAS (Closed-by-default accordion) */}
                    <section id="settings-advanced" className="py-9">
                        <button
                            type="button"
                            aria-expanded={advancedOpen}
                            onClick={() => setAdvancedOpen(prev => !prev)}
                            className="flex w-full items-center justify-between gap-4 py-1 text-left transition-colors hover:text-white"
                        >
                            <div className="space-y-1">
                                <div className="font-display text-[22px] font-semibold tracking-tight text-white xl:text-[25px]">
                                    {isEs ? "Opciones avanzadas" : "Advanced options"}
                                </div>
                                <div className="text-[14px] text-zinc-300">
                                    {isEs
                                        ? "Conexión de red, registro de diagnóstico y vigencia de precios guardados."
                                        : "Network adapter, diagnostic log, and saved price freshness."}
                                </div>
                            </div>
                            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.1] bg-white/[0.05] text-zinc-300">
                                <ChevronDown className={`wl-slide h-4.5 w-4.5 ${advancedOpen ? "rotate-180" : ""}`} />
                            </span>
                        </button>

                        {advancedOpen && (
                            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                                {!isTauri && (
                                    <p className="py-4 text-[13px] text-zinc-400">
                                        {isEs
                                            ? "La configuración de red y captura es solo de escritorio."
                                            : "Network and capture settings are desktop-only."}
                                    </p>
                                )}
                                {isTauri && (
                                    <>
                                        {/* Network Adapter */}
                                        <div className="space-y-2.5 py-5">
                                            <label className="block text-[15px] font-medium text-white">
                                                {isEs ? "Conexión de red" : "Network adapter"}
                                            </label>
                                            <div className="flex items-center gap-2.5">
                                                <GlassSelect<string>
                                                    label={isEs ? "Conexión de red" : "Network adapter"}
                                                    value={selectedAdapter}
                                                    disabled={captureBusy}
                                                    className="flex-1"
                                                    onChange={val => {
                                                        void applyCaptureUpdate({
                                                            enabled: liveEnabled,
                                                            adapterId: val === "auto" ? null : val,
                                                            debugLogEnabled,
                                                        });
                                                    }}
                                                    options={[
                                                        {
                                                            value: "auto",
                                                            label: isEs
                                                                ? "Automático (recomendado)"
                                                                : "Automatic (recommended)",
                                                        },
                                                        ...adapters.map(ad => ({
                                                            value: ad.id,
                                                            label: ad.label,
                                                        })),
                                                    ]}
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => void loadCaptureInfo()}
                                                    title={isEs ? "Buscar conexiones" : "Refresh adapters"}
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
                                                    <div className="text-[15px] font-medium text-white">
                                                        {isEs ? "Registro de diagnóstico" : "Diagnostic record"}
                                                    </div>
                                                    <div className="text-[13.5px] text-zinc-300">
                                                        {isEs
                                                            ? "Guarda un registro local útil si necesitas reportar un fallo."
                                                            : "Saves a local diagnostic record helpful when reporting an issue."}
                                                    </div>
                                                </div>

                                                <button
                                                    type="button"
                                                    role="switch"
                                                    aria-label={isEs ? "Registro de diagnóstico" : "Diagnostic record"}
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
                                                            : "border-white/[0.14] bg-elevated"
                                                    }`}
                                                >
                                                    <span
                                                        className={`inline-block wl-slide h-4 w-4 rounded-full ${
                                                            debugLogEnabled
                                                                ? "translate-x-5.5 bg-slate-950/85"
                                                                : "translate-x-1 bg-zinc-400"
                                                        }`}
                                                    />
                                                </button>
                                            </div>

                                            {debugLogEnabled && listenerStatus?.debug_log_path && (
                                                <div className="flex items-center gap-2.5 rounded-lg border border-white/[0.08] bg-surface px-3.5 py-2.5 text-[12.5px] text-zinc-200">
                                                    <span className="flex-1">
                                                        {isEs ? "Ubicación del registro" : "Record location"}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => void copyDiagnostic("path")}
                                                        className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
                                                    >
                                                        {copied === "path" ? (
                                                            <Check className="h-3.5 w-3.5 text-white" />
                                                        ) : (
                                                            <Copy className="h-3.5 w-3.5" />
                                                        )}
                                                        <span>{isEs ? "Copiar ruta" : "Copy path"}</span>
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </>
                                )}
                                {/* Saved Price Freshness & Counts */}
                                <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                    <div className="space-y-0.5">
                                        <div className="text-[15px] font-medium text-white">
                                            {isEs ? "Vigencia de precios guardados" : "Saved price freshness"}
                                        </div>
                                        <div className="tabular-nums text-[13.5px] text-zinc-300">
                                            {formatSilver(catalogStatus?.total_items ?? 0, language)}{" "}
                                            {isEs ? "objetos" : "items"} ·{" "}
                                            {formatSilver(cacheStats?.price_cache_rows ?? 0, language)}{" "}
                                            {isEs ? "precios guardados" : "saved prices"}
                                        </div>
                                    </div>

                                    {isTauri && (
                                        <GlassSelect<number>
                                            label={isEs ? "Vigencia de precios guardados" : "Saved price freshness"}
                                            value={config.price_cache_ttl_secs}
                                            className="w-auto min-w-[164px]"
                                            onChange={secs => void handleCacheDurationChange(secs)}
                                            options={CACHE_DURATIONS.map(opt => ({
                                                value: opt.secs,
                                                label: isEs ? opt.labelEs : opt.labelEn,
                                            }))}
                                        />
                                    )}
                                </div>
                            </div>
                        )}
                    </section>

                    {/* 5. GUÍA Y PRIVACIDAD */}
                    <section id="settings-guide" className="py-9">
                        <h3 className="font-display text-[22px] font-semibold tracking-tight text-white xl:text-[25px]">
                            {isEs ? "Guía y privacidad" : "Guide & privacy"}
                        </h3>

                        <div className="mt-6 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                            <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                <div className="min-w-0 space-y-1">
                                    <div className="text-[15.5px] font-medium text-white">
                                        {isEs ? "Centro de Guías de instalación" : "Installation Guides Center"}
                                    </div>
                                    <div className="text-[14px] text-zinc-300">{t.quickGuide}</div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setGuidesOpen(true)}
                                    className="endurance-press endurance-sunlight-active relative inline-flex items-center gap-2 rounded-lg border border-white/[0.22] bg-white/[0.11] px-4 py-2.5 text-[13.5px] font-semibold text-white hover:border-white/[0.32] hover:bg-white/[0.17]"
                                >
                                    <Monitor className="h-4 w-4" />
                                    <span>{isEs ? "Abrir guías" : "Open guides"}</span>
                                </button>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-4 py-5">
                                <div className="min-w-0 space-y-1">
                                    <div className="text-[15.5px] font-medium text-white">{t.privacyTitle}</div>
                                    <div className="text-[14px] text-zinc-300">{t.privacySummary}</div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setInfoDialog("privacy")}
                                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-[13.5px]"
                                >
                                    <ShieldCheck className="h-4 w-4 text-zinc-300" />
                                    <span>{isEs ? "Ver detalles" : "View details"}</span>
                                </button>
                            </div>
                        </div>
                    </section>

                    {/* 6. APOYAR A ENDURANCE / COLABORADORES */}
                    <section id="settings-donations" className="py-7">
                        <div className="divide-y divide-white/[0.08] rounded-2xl border border-white/[0.10] bg-white/[0.03] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]">
                            <div className="flex flex-col gap-5 p-5 sm:p-6 lg:flex-row lg:items-center lg:justify-between">
                                <div className="min-w-0 flex-1 space-y-2.5">
                                    <div className="flex items-center gap-3">
                                        <img
                                            src="/assets/icons/albion/icon_module_silver.png"
                                            alt=""
                                            className="size-10 shrink-0 object-contain"
                                        />
                                        <div>
                                            <h3 className="font-display text-[21px] font-semibold tracking-tight text-white xl:text-[23px]">
                                                {isEs ? "Apoyar a Endurance" : "Support Endurance"}
                                            </h3>
                                            <p className="text-[12.5px] font-medium text-zinc-300">
                                                {isEs
                                                    ? "Herramienta gratuita y de código abierto · Comunidad de jugadores"
                                                    : "Free & open-source tool · Player community"}
                                            </p>
                                        </div>
                                    </div>
                                    <p className="max-w-2xl text-[13.5px] leading-relaxed text-zinc-200">
                                        {isEs
                                            ? "Endurance es completamente gratuito y todas sus funciones están abiertas para todos. Si quieres apoyar voluntariamente el proyecto con Silver dentro del juego o compartir sugerencias, únete al Discord de la comunidad."
                                            : "Endurance is completely free with every feature open to everyone. If you would like to voluntarily support the project with in-game Silver or share feedback, join the community Discord."}
                                    </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-3 lg:shrink-0 lg:flex-col lg:items-end">
                                    <div className="flex items-center gap-3 rounded-xl border border-white/[0.10] bg-white/[0.04] px-4 py-2.5">
                                        <img
                                            src="/assets/icons/albion/icon_module_silver.png"
                                            alt=""
                                            className="size-5 shrink-0 object-contain"
                                        />
                                        <div
                                            className="leading-tight"
                                            title={formatExactSupporterSilver(totalSilver, language)}
                                        >
                                            <div className="font-display text-[20px] font-bold tracking-tight text-white tabular-nums">
                                                {formatSupporterSilver(totalSilver)}
                                            </div>
                                            <div className="text-[11.5px] text-zinc-300 tabular-nums">
                                                {sortedSupporters.length === 0
                                                    ? isEs
                                                        ? `Aporte comunitario · v${version}`
                                                        : `Community support · v${version}`
                                                    : `${sortedSupporters.length} ${
                                                          sortedSupporters.length === 1
                                                              ? isEs
                                                                  ? "colaborador"
                                                                  : "supporter"
                                                              : isEs
                                                                ? "colaboradores"
                                                                : "supporters"
                                                      }`}
                                            </div>
                                        </div>
                                    </div>
                                    <ExternalLinkButton
                                        primary
                                        discord
                                        isEs={isEs}
                                        url={COMMUNITY_DISCORD_URL}
                                        label={isEs ? "Unirse al Discord para apoyar" : "Join Discord to support"}
                                        onNotify={onNotify}
                                    />
                                </div>
                            </div>

                            {/* Supporter Wall */}
                            <div className="px-5 py-4 sm:px-6">
                                {sortedSupporters.length === 0 ? (
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                                        <span className="font-display text-[15px] font-semibold text-white">
                                            {isEs ? "Colaboradores" : "Supporters"}
                                        </span>
                                        <span className="text-zinc-300">
                                            {isEs
                                                ? "Sé el primer colaborador en aparecer aquí · Los aportes voluntarios en Silver se reconocen con su nombre."
                                                : "Be the first supporter listed here · Voluntary Silver contributions are recognized by name."}
                                        </span>
                                    </div>
                                ) : (
                                    <div className="space-y-3.5">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <h4 className="font-display text-[16px] font-semibold tracking-tight text-white">
                                                {isEs ? "Colaboradores" : "Supporters"}
                                            </h4>
                                            <span className="text-[12.5px] text-zinc-300">
                                                {isEs
                                                    ? "Gracias a quienes apoyan voluntariamente a la comunidad."
                                                    : "Thank you to everyone voluntarily supporting the community."}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                            {sortedSupporters.map((entry, idx) => (
                                                <div
                                                    key={`${entry.name}-${idx}`}
                                                    className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.10] bg-white/[0.04] p-3.5"
                                                >
                                                    <div className="flex items-start justify-between gap-3">
                                                        <div className="min-w-0">
                                                            <div className="flex flex-wrap items-center gap-2">
                                                                <span className="truncate font-display text-[15px] font-semibold text-white">
                                                                    {entry.name}
                                                                </span>
                                                                {entry.badge && (
                                                                    <span className="rounded-full border border-white/[0.18] bg-white/[0.08] px-2 py-0.5 text-[10.5px] font-semibold text-zinc-100">
                                                                        {entry.badge}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {entry.note && (
                                                                <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-300">
                                                                    {entry.note}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <span
                                                            className="inline-flex shrink-0 items-center gap-1.5 font-display text-[14px] font-semibold text-zinc-100 tabular-nums"
                                                            title={formatExactSupporterSilver(
                                                                entry.silverAmount,
                                                                language,
                                                            )}
                                                        >
                                                            <img
                                                                src="/assets/icons/albion/icon_module_silver.png"
                                                                alt=""
                                                                className="size-4 shrink-0 object-contain"
                                                            />
                                                            {formatSupporterSilver(entry.silverAmount)}
                                                        </span>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* 7. Acerca de Endurance */}
                    <section id="settings-about" className="pt-7">
                        <div className="flex flex-col gap-5 rounded-2xl border border-white/[0.10] bg-white/[0.03] p-5 sm:p-6 lg:flex-row lg:items-center lg:justify-between">
                            <div className="min-w-0 flex-1 space-y-2.5">
                                <div className="flex items-center gap-3.5">
                                    <EnduranceShieldMark size={52} />
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-baseline gap-2.5">
                                            <h3 className="font-display text-2xl font-bold leading-tight tracking-tight text-white xl:text-[26px]">
                                                Endurance
                                            </h3>
                                            <span className="text-[13px] font-medium text-zinc-300">
                                                v{version} · GPL-3.0
                                            </span>
                                        </div>
                                        <p className="mt-0.5 text-[13.5px] leading-relaxed text-zinc-200">
                                            {isEs
                                                ? "Compañero de escritorio gratuito y de código abierto para Albion Online. No afiliado a Sandbox Interactive GmbH."
                                                : "Free and open-source desktop companion for Albion Online. Not affiliated with Sandbox Interactive GmbH."}
                                        </p>
                                    </div>
                                </div>
                            </div>

                            <div className="flex shrink-0 flex-col items-start gap-2.5 lg:items-end">
                                <div className="flex flex-wrap items-center gap-2.5">
                                    {isTauri ? (
                                        <button
                                            type="button"
                                            className="wl-btn-secondary relative inline-flex items-center gap-2 overflow-hidden rounded-lg px-4 py-2.5 text-[13.5px]"
                                            disabled={updates.status === "checking"}
                                            onClick={() => void updates.check()}
                                        >
                                            {updates.status === "checking" && (
                                                <>
                                                    <span aria-hidden="true" className="endurance-update-sweep" />
                                                    <span
                                                        aria-hidden="true"
                                                        className="endurance-update-orbit relative z-[1]"
                                                    />
                                                </>
                                            )}
                                            <span className="relative z-[1]">
                                                {updates.status === "checking" ? t.updateChecking : t.updateCheckBtn}
                                            </span>
                                        </button>
                                    ) : (
                                        <a
                                            href={DESKTOP_RELEASES_URL}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                                        >
                                            <ExternalLink className="size-4" />
                                            {isEs
                                                ? "Actualizaciones en la app de escritorio"
                                                : "Updates in the desktop app"}
                                        </a>
                                    )}
                                    <ExternalLinkButton
                                        isEs={isEs}
                                        url={GITHUB_REPO_URL}
                                        label={isEs ? "Ver código en GitHub" : "GitHub Repository"}
                                        onNotify={onNotify}
                                    />
                                </div>
                                {import.meta.env.DEV && <PreviewUpdateButton language={language} />}
                                <div
                                    role="status"
                                    aria-live="polite"
                                    className="max-w-sm text-[13px] leading-relaxed text-zinc-200 empty:hidden lg:text-right"
                                >
                                    {updates.status === "current" && (
                                        <span className="endurance-update-check-pop inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/[0.11] px-3 py-1 text-[12.5px] font-medium text-emerald-200 tabular-nums">
                                            <span className="inline-flex size-4 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300">
                                                <Check className="h-3 w-3" strokeWidth={2.75} />
                                            </span>
                                            <span>
                                                Endurance v{version} · {t.updateUpToDate}
                                            </span>
                                        </span>
                                    )}
                                    {updates.status === "unavailable" && (
                                        <span className="text-zinc-300">{t.updateUnavailable}</span>
                                    )}
                                    {updates.status === "available" && updates.update && (
                                        <button
                                            type="button"
                                            className="inline-flex items-center gap-2 rounded-full border border-white/[0.22] bg-white/[0.10] px-3 py-1 text-[12.5px] font-semibold text-white hover:border-white/[0.34] hover:bg-white/[0.16]"
                                            onClick={() => updates.setOpen(true)}
                                        >
                                            <span className="endurance-update-dot" aria-hidden="true" />
                                            <span>
                                                {t.updateNewVersion} v{updates.update.version}
                                            </span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    </section>
                </div>
            </div>

            <GuidesCenterModal
                open={guidesOpen}
                language={language}
                detectedOs={diagnostic?.os}
                linuxCommandHint={diagnostic?.command_hint}
                onClose={() => setGuidesOpen(false)}
                onNotify={onNotify}
            />

            <EnduranceInfoDialog
                kind={infoDialog}
                language={language}
                onClose={() => setInfoDialog(null)}
                onNotify={onNotify}
            />
        </div>
    );
}
