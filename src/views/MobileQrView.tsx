import { useQuoteClock } from "../lib/useQuoteClock";
import { formatClock } from "../lib/clock.ts";
import {
    BatteryFull,
    Check,
    ChevronDown,
    Copy,
    MapPin,
    MonitorSmartphone,
    QrCode,
    ShieldCheck,
    Signal,
    Smartphone,
    Sun,
    Tablet,
    Wifi,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { AstraToggle } from "../components/AstraToggle";
import { EnduranceShieldMark } from "../components/TopNav";
import { FameIcon } from "../components/icons/FameIcon";
import { SilverIcon } from "../components/icons/SilverIcon";
import { fraction, nonNegative, perSecond } from "../lib/combatMath";
import { readLootPrices, subscribeLootPrices } from "../lib/aodpCache";
import { profitRevision, readCustody, subscribeCapture, subscribeProfit } from "../lib/lootCapture";
import { selectPersonalLoot } from "../lib/lootState";
import { formatCompactSilver } from "../lib/i18n";
import { listenWithSnapshot } from "../lib/liveSnapshot";
import {
    computeHourlyRate,
    formatDurationHms,
    loadLiveSession,
    subscribeLanQrStatus,
    type LiveSessionState,
} from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import { DESKTOP_RELEASES_URL, isTauriRuntime } from "../lib/webAdapter.ts";
import type { AlbionServer, CombatLootLiveUpdate, LanQrStatus, Language, MobileViewMode, PartyRole } from "../types/endurance";

interface MobileQrViewProps {
    server: AlbionServer;
    player: string | null;
    language: Language;
    onNotify: (msg: string) => void;
}

const EMPTY_STATUS: LanQrStatus = {
    running: false,
    url: null,
    lan_ip: null,
    port: null,
    qr_svg: null,
    connected_clients: 0,
    view_mode: "solo",
    keep_screen_awake: true,
    error: null,
};

type MobilePrefs = { mode: MobileViewMode; awake: boolean };

// LAN preferences are app-wide. Serialize writes even across a quick unmount,
// skipping superseded clicks that haven't reached the desktop yet.
let pendingPrefs: MobilePrefs | null = null;
let prefsWrite = Promise.resolve();
function saveMobilePrefs(next: MobilePrefs) {
    pendingPrefs = next;
    prefsWrite = prefsWrite.then(async () => {
        if (pendingPrefs !== next) return;
        try {
            await api.updateLanQrPrefs(next.mode, next.awake);
        } catch {
            // The local preview also works outside the desktop runtime.
        } finally {
            if (pendingPrefs === next) pendingPrefs = null;
        }
    });
}

const ModeSwitch = memo(function ModeSwitch({
    mode,
    es,
    compact = false,
    onChange,
}: {
    mode: MobileViewMode;
    es: boolean;
    compact?: boolean;
    onChange: (mode: MobileViewMode) => void;
}) {
    const modes = [
        ["solo", es ? "En solitario" : "Solo"],
        ["party", es ? "Grupo" : "Party"],
        ["loot", es ? "Botín" : "Loot"],
    ] as const;
    const index = modes.findIndex(([id]) => id === mode);
    return (
        <div
            role="group"
            aria-label={es ? "Vista del móvil" : "Phone view"}
            className={`rounded-full border border-white/10 bg-white/[0.06] p-1 ${
                compact ? "my-2 shrink-0 text-[10px]" : "w-full max-w-[340px] text-xs"
            }`}
        >
            <div className="relative grid grid-cols-3">
                <span
                    aria-hidden
                    className="wl-slide pointer-events-none absolute inset-y-0 left-0 w-1/3 rounded-full border border-ice/25 bg-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                    style={{ transform: `translate3d(${index * 100}%,0,0)` }}
                />
                {modes.map(([id, label]) => (
                    <button
                        key={id}
                        type="button"
                        aria-pressed={mode === id}
                        className={`endurance-press relative min-w-0 rounded-full text-center font-semibold whitespace-nowrap text-zinc-300 hover:text-white aria-pressed:text-ice ${compact ? "py-1" : "py-1.5"}`}
                        onClick={() => onChange(id)}
                    >
                        {label}
                    </button>
                ))}
            </div>
        </div>
    );
});

function formatCompactNum(v: number): string {
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
    return String(Math.trunc(v));
}

function previewRoleMeta(role: PartyRole, isEs: boolean) {
    switch (role) {
        case "healer":
            return { label: "Healer", color: "#34D399", tint: "rgba(52, 211, 153, 0.22)" };
        case "support":
            return { label: isEs ? "Soporte" : "Support", color: "#c5b8d7", tint: "rgba(197,184,215, 0.22)" };
        case "tank":
            return { label: isEs ? "Tanque" : "Tank", color: "#dfc184", tint: "rgba(223,193,132, 0.22)" };
        case "dps":
            return { label: "DPS", color: "#f4f4f7", tint: "rgba(244,244,247, 0.22)" };
        default:
            return { label: "—", color: "#CBD5E1", tint: "rgba(255,255,255,0.08)" };
    }
}

function PreviewPaceChart({ silver, height = 44 }: { silver: number; height?: number }) {
    const val = nonNegative(silver);
    const [history, setHistory] = useState([val, val]);
    useEffect(() => {
        setHistory(previous => {
            const last = previous[previous.length - 1];
            if (val === last) return previous;
            return val < last ? [val, val] : [...previous.slice(-23), val];
        });
    }, [val]);
    const pts = history.map(v => fraction(v, val));
    const w = 240;
    const h = 64;
    const line = pts
        .map((p, i) => `${i === 0 ? "M" : "L"}${(i * w) / (pts.length - 1)} ${(h - 6 - p * (h - 14)).toFixed(1)}`)
        .join(" ");
    const area = `${line} L${w} ${h} L0 ${h} Z`;
    return (
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full" style={{ height }} aria-hidden>
            <defs>
                <linearGradient id="qrPreviewPace" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f4f4f7" stopOpacity="0.34" />
                    <stop offset="100%" stopColor="#f4f4f7" stopOpacity="0.02" />
                </linearGradient>
            </defs>
            <path d={area} fill="url(#qrPreviewPace)" />
            <path
                d={line}
                fill="none"
                stroke="#f4f4f7"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

export function MobileQrView({ server, player, language, onNotify }: MobileQrViewProps) {
    const isEs = language === "es";
    const isTauri = isTauriRuntime();
    const [status, setStatus] = useState<LanQrStatus>(EMPTY_STATUS);
    const [prefs, setPrefs] = useState<MobilePrefs>(() => pendingPrefs ?? { mode: "solo", awake: true });
    const [previewDevice, setPreviewDevice] = useState<"phone" | "tablet">("phone");
    const { mode: viewMode, awake: keepAwake } = prefs;
    const latest = useRef(prefs);
    const localChoice = useRef(pendingPrefs !== null);
    const [busy, setBusy] = useState(false);
    const [copiedUrl, setCopiedUrl] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);

    // The local preview works even when LAN sharing is off.
    const [capturedSession, setSession] = useState<LiveSessionState>(() => loadLiveSession());
    const [combatLoot, setCombatLoot] = useState<CombatLootLiveUpdate | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const copyUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const toggling = useRef(false);

    useEffect(() => {
        return () => {
            if (copyUrlTimerRef.current) clearTimeout(copyUrlTimerRef.current);
            setCopiedUrl(false);
        };
    }, []);

    // Initial status, events and the start/stop response race each other. A
    // completed toggle also invalidates a slow initial snapshot.
    const connectionRevision = useRef(0);
    const acceptStatus = useCallback((next: LanQrStatus) => {
        connectionRevision.current++;
        setStatus(next);
        if (localChoice.current) return;
        latest.current = {
            mode: next.view_mode ?? latest.current.mode,
            awake: next.keep_screen_awake ?? latest.current.awake,
        };
        setPrefs(latest.current);
    }, []);

    useEffect(() => {
        const initialRevision = connectionRevision.current;
        const unlistenQr = listenWithSnapshot(subscribeLanQrStatus, api.getLanQrStatus, (next, isEvent) => {
            if (!isEvent && connectionRevision.current !== initialRevision) return;
            // An older write may echo after a newer mode or connection was chosen.
            if (
                isEvent &&
                localChoice.current &&
                ((next.view_mode && next.view_mode !== latest.current.mode) ||
                    (next.keep_screen_awake != null && next.keep_screen_awake !== latest.current.awake))
            )
                return;
            acceptStatus(next);
        });
        const unlistenCapture = subscribeCapture(({ session, party }) => {
            if (session) setSession(session);
            if (party) setCombatLoot(party.live);
        });
        return () => {
            unlistenQr();
            unlistenCapture();
        };
    }, [acceptStatus]);

    const prices = useSyncExternalStore(subscribeLootPrices, readLootPrices);
    const quoteNow = useQuoteClock();
    useSyncExternalStore(subscribeProfit, profitRevision);
    const custody = readCustody(server, player ?? "", capturedSession.startedAt);
    const session = useMemo(() => selectPersonalLoot(capturedSession, custody, server, prices, quoteNow).personal,
        [capturedSession, custody, server, prices, quoteNow]);

    useEffect(() => {
        const interval = session.status === "active" && session.startedAt ? 1_000 : 60_000;
        setNowMs(Date.now());
        let timer: ReturnType<typeof setInterval> | null = null;
        const startTick = () => {
            if (timer !== null) return;
            timer = setInterval(() => setNowMs(Date.now()), interval);
        };
        const stopTick = () => {
            if (timer !== null) {
                clearInterval(timer);
                timer = null;
            }
        };
        const onVisibility = () => {
            if (document.visibilityState === "visible") {
                setNowMs(Date.now());
                startTick();
            } else {
                stopTick();
            }
        };
        if (document.visibilityState === "visible") {
            startTick();
        }
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            stopTick();
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [session.status, session.startedAt]);

    const syncMobilePrefs = useCallback((change: Partial<MobilePrefs>) => {
        const next = { ...latest.current, ...change };
        latest.current = next;
        localChoice.current = true;
        setPrefs(next);
        saveMobilePrefs(next);
    }, []);
    const selectMode = useCallback(
        (mode: MobileViewMode) => {
            if (!localChoice.current || mode !== latest.current.mode) syncMobilePrefs({ mode });
        },
        [syncMobilePrefs],
    );

    async function handleToggle() {
        if (toggling.current) return;
        toggling.current = true;
        setBusy(true);
        try {
            if (status.running) {
                const next = await api.stopLanQr();
                acceptStatus(next);
                onNotify(isEs ? "Pantalla móvil desactivada." : "Mobile screen stopped.");
            } else {
                const next = await api.startLanQr(language);
                acceptStatus(next);
                // The LAN service retains preferences across starts and stops.
                onNotify(
                    isEs
                        ? "Pantalla móvil lista. Escanea el QR con tu móvil."
                        : "Mobile screen ready. Scan the QR code with your phone.",
                );
            }
        } catch {
            onNotify(
                isEs
                    ? "No se pudo cambiar la conexión. Inténtalo de nuevo."
                    : "Could not change the connection. Please try again.",
            );
        } finally {
            toggling.current = false;
            setBusy(false);
        }
    }

    async function handleCopyUrl() {
        if (!status.url) return;
        const ok = await copyToClipboard(status.url);
        if (!ok) return;
        setCopiedUrl(true);
        onNotify(isEs ? "Enlace copiado." : "Link copied.");
        if (copyUrlTimerRef.current) clearTimeout(copyUrlTimerRef.current);
        copyUrlTimerRef.current = setTimeout(() => setCopiedUrl(false), 1800);
    }

    const qrImageSrc = useMemo(
        () => (status.qr_svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(status.qr_svg)}` : null),
        [status.qr_svg],
    );

    const statusText = status.running
        ? isEs
            ? `Activa · ${status.connected_clients} ${status.connected_clients === 1 ? "conectado" : "conectados"}`
            : `Active · ${status.connected_clients} connected`
        : isEs
          ? "Desactivada"
          : "Off";

    // Derived phone preview telemetry
    const effectiveElapsedMs =
        session.status === "active" && session.startedAt
            ? Math.max(session.elapsedMs, nowMs - session.startedAt)
            : session.elapsedMs;
    const silverPerHour = computeHourlyRate(session.estimatedSilver, effectiveElapsedMs);
    const totalChests = session.chests.green + session.chests.blue + session.chests.purple + session.chests.gold;
    const recentDrops = session.recentPickups.length > 0 ? session.recentPickups : session.highlightedLoot;
    const partyMembers = useMemo(
        () =>
            (combatLoot?.in_party ? combatLoot.party_members : [])
                .map(member => ({
                    ...member,
                    value: nonNegative(member.role === "healer" ? member.healing : member.damage),
                }))
                .sort((a, b) => b.value - a.value),
        [combatLoot],
    );
    const maxMetric = partyMembers[0]?.value ?? 0;

    const famePerHour =
        effectiveElapsedMs === session.elapsedMs && session.famePerHour !== null
            ? session.famePerHour
            : computeHourlyRate(session.totalFame, effectiveElapsedMs);
    const connected = status.running && status.connected_clients > 0;
    const zone = session.zoneName || combatLoot?.zone_name;
    const live = session.status === "active";
    const rate = (n: number | null) => (n === null ? "—" : formatCompactSilver(n, language));
    const modeLabel = isEs ? "Vista del móvil" : "Phone view";
    const copyLabel = isEs ? "Copiar enlace" : "Copy link";
    const phoneTime = formatClock(nowMs);

    return (
        <div className="[&_:focus-visible]:outline-ice flex tabular-nums py-[clamp(12px,4vh,56px)] items-center justify-center">
            <div className="grid w-full max-w-[1480px] grid-cols-1 items-center gap-y-6 gap-x-8 xl:gap-x-10 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1.12fr)]">
                <section className="endurance-glass rounded-2xl px-[clamp(22px,2.1vw,40px)] [text-shadow:0_1px_2px_rgba(4,8,16,0.40)]">
                    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] py-4 2xl:py-5">
                        <div>
                            <h2 className="font-display text-[22px] font-semibold 2xl:text-[26px]">
                                {isEs ? "Pantalla móvil" : "Mobile display"}
                            </h2>
                            <p className="mt-1 flex items-center gap-2 text-[12px] text-zinc-300">
                                <span
                                    className={
                                        "size-1.5 rounded-full " +
                                        (connected ? "bg-[#52B788]" : status.running ? "bg-ice" : "bg-zinc-500")
                                    }
                                />
                                {statusText}
                            </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                            <span
                                className={`text-[13px] font-semibold motion-safe:transition-colors ${status.running ? "text-ice" : "text-zinc-200"}`}
                            >
                                {isEs ? "Activar pantalla móvil" : "Enable mobile display"}
                            </span>
                            <AstraToggle
                                checked={status.running}
                                disabled={busy || !isTauri}
                                busy={busy}
                                ariaLabel={isEs ? "Activar pantalla móvil" : "Enable mobile display"}
                                onChange={handleToggle}
                            />
                        </div>
                    </header>
                    {!isTauri && (
                        <p className="border-b border-white/[0.08] py-2.5 text-xs leading-relaxed text-zinc-300">
                            {isEs
                                ? "La conexión por red local está disponible en la app de escritorio. "
                                : "Local network connection is available in the desktop app. "}
                            <a
                                className="font-semibold text-ice underline-offset-2 hover:underline"
                                href={DESKTOP_RELEASES_URL}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {isEs ? "Descargar" : "Download"}
                            </a>
                        </p>
                    )}
                    <div className="flex items-center gap-5 py-5 2xl:gap-7 2xl:py-6">
                        {status.running && qrImageSrc ? (
                            <img
                                className="mobile-preview aspect-square w-[clamp(176px,16vw,264px)] shrink-0 rounded-xl bg-white p-3.5 shadow-[0_10px_28px_rgba(0,0,0,0.28)] [image-rendering:pixelated]"
                                src={qrImageSrc}
                                decoding="sync"
                                alt={isEs ? "Código QR de Endurance" : "Endurance QR code"}
                            />
                        ) : (
                            <div className="relative grid aspect-square w-[clamp(176px,16vw,264px)] shrink-0 place-items-center rounded-xl border border-white/[0.14] bg-white/[0.05] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]">
                                <QrCode className="size-[55%] text-zinc-300" strokeWidth={1.15} />
                                {[0, 1, 2, 3].map(i => (
                                    <span
                                        key={i}
                                        style={{ transform: "rotate(" + i * 90 + "deg)" }}
                                        className="absolute inset-4 before:absolute before:top-0 before:left-0 before:size-6 before:rounded-tl-lg before:border-t-2 before:border-l-2 before:border-white/25"
                                    />
                                ))}
                            </div>
                        )}
                        <div className="min-w-0 flex-1">
                            <h3 className="text-lg font-semibold 2xl:text-xl">
                                {status.running
                                    ? isEs
                                        ? "Escanea el código QR"
                                        : "Scan the QR code"
                                    : isEs
                                      ? "Conecta tu móvil"
                                      : "Connect your phone"}
                            </h3>
                            <p className="mt-2 text-[13px] leading-relaxed text-zinc-300 2xl:text-sm">
                                {status.running
                                    ? isEs
                                        ? "Conecta el móvil a la misma red que tu PC. Escanea el código con la cámara y abre el enlace."
                                        : "Open your phone camera on the same Wi-Fi network as your PC."
                                    : isEs
                                      ? !isTauri
                                          ? "La vista previa interactiva está disponible aquí; la conexión LAN requiere la app de escritorio."
                                          : "Conecta el móvil y el PC a la misma red. Activa la pantalla móvil para generar el código QR."
                                      : !isTauri
                                        ? "The interactive preview is available here; LAN connection requires the desktop app."
                                        : "Connect your phone and PC to the same network. Enable the mobile display to get a QR code."}
                            </p>
                            <div className="mt-4 flex min-h-8 min-w-0 items-center gap-2">
                                {status.running && status.url && (
                                    <button
                                        type="button"
                                        aria-label={copyLabel}
                                        title={copyLabel}
                                        className="endurance-press endurance-sunlight-hover relative border border-white/[0.12] bg-white/[0.06] text-zinc-200 hover:text-white inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
                                        onClick={handleCopyUrl}
                                    >
                                        {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                                        {copyLabel}
                                    </button>
                                )}
                            </div>
                            <span className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-zinc-300">
                                <ShieldCheck size={14} />
                                {isEs ? "Solo lectura · Enlace temporal" : "Read only · Temporary link"}
                            </span>
                        </div>
                    </div>
                    {status.error && (
                        <p className="pb-3 text-xs text-zinc-200" role="alert">
                            {isEs
                                ? "Comprueba la conexión Wi-Fi y vuelve a intentarlo."
                                : "Check your Wi-Fi and try again."}
                        </p>
                    )}
                    <div className="flex items-center justify-between gap-3 border-t border-white/[0.08] py-4 2xl:py-5">
                        <span className="flex items-center gap-2.5 text-[13px] font-medium">
                            <MonitorSmartphone size={16} className="text-zinc-300" />
                            {modeLabel}
                        </span>
                        <ModeSwitch es={isEs} mode={viewMode} onChange={selectMode} />
                    </div>
                    <button
                        type="button"
                        className="flex w-full items-center gap-2.5 hover:text-white focus-visible:text-ice border-t border-white/[0.08] py-4 text-[13px] font-medium 2xl:py-5"
                        role="switch"
                        aria-checked={keepAwake}
                        onClick={() => syncMobilePrefs({ awake: !latest.current.awake })}
                    >
                        <Sun size={16} className="text-zinc-300" />
                        {isEs ? "Mantener la pantalla encendida" : "Keep screen awake"}
                        <span
                            className={
                                "ml-auto flex h-5 w-9 items-center rounded-full border p-0.5 motion-safe:transition-colors " +
                                (keepAwake ? "border-ice bg-ice" : "border-white/12 bg-graphite")
                            }
                        >
                            <span
                                className={
                                    "wl-slide size-3.5 rounded-full " +
                                    (keepAwake ? "bg-zinc-800 [transform:translateX(1rem)]" : "bg-zinc-200")
                                }
                            />
                        </span>
                    </button>
                    <button
                        className="flex w-full items-center gap-2.5 hover:text-white focus-visible:text-ice border-t border-white/[0.08] py-4 text-[13px] text-zinc-300 2xl:py-5"
                        type="button"
                        onClick={() => setHelpOpen(!helpOpen)}
                        aria-expanded={helpOpen}
                    >
                        <Wifi size={16} />
                        {isEs ? "¿No se conecta?" : "Having trouble connecting?"}
                        <ChevronDown
                            className={"wl-slide ml-auto " + (helpOpen ? "[transform:rotate(180deg)]" : "")}
                            size={15}
                        />
                    </button>
                    {helpOpen && (
                        <div className="endurance-swap space-y-3 pb-5 text-xs leading-relaxed text-zinc-300">
                            <p>
                                {isEs
                                    ? "Comprueba que ambos dispositivos estén en la misma red Wi-Fi. Si no se conectan, desactiva la pantalla móvil y vuelve a activarla para crear otro enlace."
                                    : "Check that both devices are on the same Wi-Fi network. If they still won't connect, turn the mobile display off and back on to create a new link."}
                            </p>
                        </div>
                    )}
                </section>

                <div className="flex flex-col items-center gap-2.5">
                    {/* Móvil / Tablet device preview toggle */}
                    <div
                        role="group"
                        aria-label={isEs ? "Tamaño de vista previa" : "Preview device"}
                        className="endurance-glass relative grid w-[204px] grid-cols-2 rounded-full p-1 text-xs"
                    >
                        <span
                            aria-hidden
                            className="wl-slide pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/2)] rounded-full border border-ice/30 bg-ice/[0.14] shadow-[inset_0_1px_0_rgba(255,255,255,0.20)]"
                            style={{
                                transform: `translate3d(${previewDevice === "tablet" ? 100 : 0}%,0,0)`,
                            }}
                        />
                        <button
                            type="button"
                            aria-pressed={previewDevice === "phone"}
                            onClick={() => setPreviewDevice("phone")}
                            className="endurance-press relative z-10 flex items-center justify-center gap-1.5 rounded-full py-1.5 font-semibold text-zinc-300 hover:text-white aria-pressed:text-ice"
                        >
                            <Smartphone size={13} />
                            {isEs ? "Móvil" : "Phone"}
                        </button>
                        <button
                            type="button"
                            aria-pressed={previewDevice === "tablet"}
                            onClick={() => setPreviewDevice("tablet")}
                            className="endurance-press relative z-10 flex items-center justify-center gap-1.5 rounded-full py-1.5 font-semibold text-zinc-300 hover:text-white aria-pressed:text-ice"
                        >
                            <Tablet size={13} />
                            {isEs ? "Tablet" : "Tablet"}
                        </button>
                    </div>

                    {previewDevice === "phone" ? (
                        <div key="phone" className="companion-phone endurance-glass">
                            <div className="flex h-full flex-col overflow-hidden rounded-[inherit] border-[3px] border-white/[0.14] bg-[linear-gradient(165deg,rgba(18,24,38,0.44),rgba(12,17,28,0.50))] px-[7%] pb-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] [text-shadow:0_1px_2px_rgba(4,8,16,0.42)]">
                                <div
                                    aria-hidden
                                    className="relative flex h-[7%] shrink-0 items-center justify-between text-[11px] font-semibold"
                                >
                                    <span className="pl-2">{phoneTime}</span>
                                    <div className="absolute left-1/2 flex h-5 w-[32%] -translate-x-1/2 items-center justify-end rounded-full border border-white/[0.08] bg-black/45 pr-2">
                                        <span className="size-2 rounded-full bg-white/12 ring-1 ring-white/12" />
                                    </div>
                                    <span className="flex items-center gap-1">
                                        <Signal size={12} />
                                        <Wifi size={12} />
                                        <BatteryFull size={15} />
                                    </span>
                                </div>
                                <div className="flex h-[9%] shrink-0 items-center gap-2">
                                    <EnduranceShieldMark size={24} />
                                    <span className="font-display text-[16px] font-bold">Endurance</span>
                                    <span className="ml-auto flex items-center gap-1.5 text-[10px] text-zinc-300">
                                        <span
                                            className={"size-1.5 rounded-full " + (live ? "bg-ice" : "bg-zinc-500")}
                                        />
                                        {live ? (isEs ? "En vivo" : "Live") : isEs ? "En espera" : "Idle"}
                                    </span>
                                </div>
                                <div className="flex h-[18%] shrink-0 flex-col justify-center border-y border-white/[0.08]">
                                    <span className="flex items-center gap-1.5 text-[11.5px] text-zinc-300">
                                        <MapPin size={12} className="shrink-0" />
                                        <span className="truncate">
                                            {zone || (isEs ? "Esperando zona" : "Waiting for zone")}
                                        </span>
                                    </span>
                                    <div className="font-display mt-0.5 text-[clamp(30px,4.5vh,42px)] leading-tight font-semibold">
                                        {formatDurationHms(effectiveElapsedMs)}
                                    </div>
                                </div>
                                <div className="flex h-[18%] shrink-0 items-center justify-between gap-2 border-b border-white/[0.08]">
                                    <div>
                                        <span className="flex items-center gap-1.5 text-[10.5px] text-zinc-300">
                                            <SilverIcon width="14" height="14" />
                                            {isEs ? "Plata/h" : "Silver/h"}
                                        </span>
                                        <p className="font-display mt-0.5 text-[clamp(20px,3vh,26px)] font-bold text-white">
                                            {rate(silverPerHour)}
                                        </p>
                                    </div>
                                    <div>
                                        <span className="flex items-center gap-1.5 text-[10.5px] text-zinc-300">
                                            <FameIcon width="14" height="14" />
                                            {isEs ? "Fama/h" : "Fame/h"}
                                        </span>
                                        <p className="font-display mt-0.5 text-[clamp(20px,3vh,26px)] font-semibold">
                                            {rate(famePerHour)}
                                        </p>
                                    </div>
                                </div>
                                <div
                                    key={viewMode}
                                    className="mobile-preview flex tabular-nums min-h-0 flex-1 flex-col justify-evenly text-[12px]"
                                >
                                    {viewMode === "solo" ? (
                                        <>
                                            <div className="rounded-lg border border-white/[0.08] bg-white/[0.04] p-2">
                                                <PreviewPaceChart silver={session.estimatedSilver} height={42} />
                                            </div>
                                            {[
                                                [isEs ? "Plata total" : "Total silver", session.estimatedSilver],
                                                [isEs ? "Fama total" : "Total fame", session.totalFame],
                                                [isEs ? "Cofres abiertos" : "Chests opened", totalChests],
                                            ].map(([label, n]) => (
                                                <div
                                                    className="flex items-center justify-between text-zinc-300"
                                                    key={label}
                                                >
                                                    <span>{label}</span>
                                                    <strong className="font-display text-[14.5px] text-white">
                                                        {rate(Number(n))}
                                                    </strong>
                                                </div>
                                            ))}
                                        </>
                                    ) : viewMode === "party" ? (
                                        <>
                                            {!partyMembers.length && (
                                                <span className="text-center text-zinc-300">
                                                    {isEs ? "Esperando al grupo" : "Waiting for party"}
                                                </span>
                                            )}
                                            {partyMembers.slice(0, 4).map(p => {
                                                const role = previewRoleMeta(p.role, isEs);
                                                const val = p.value;
                                                return (
                                                    <div
                                                        key={p.player_name}
                                                        className="relative flex items-center gap-2 overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1.5"
                                                    >
                                                        <span
                                                            aria-hidden
                                                            className="absolute inset-0 origin-left"
                                                            style={{
                                                                transform: `scaleX(${fraction(val, maxMetric)})`,
                                                                background: role.tint,
                                                            }}
                                                        />
                                                        <AlbionItemIcon
                                                            size={24}
                                                            itemId={p.weapon_id ?? ""}
                                                            className="relative border-white/10"
                                                        />
                                                        <span className="relative flex-1 truncate font-medium">
                                                            {p.player_name}
                                                        </span>
                                                        <span
                                                            className="relative text-[11px] font-bold"
                                                            style={{ color: role.color }}
                                                        >
                                                            {formatCompactNum(val)}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </>
                                    ) : (
                                        <>
                                            {!recentDrops.length && (
                                                <span className="text-center text-zinc-300">
                                                    {isEs ? "Sin botín reciente" : "No recent loot"}
                                                </span>
                                            )}
                                            {recentDrops.slice(0, 4).map(drop => (
                                                <div key={drop.id} className="flex items-center gap-2">
                                                    <AlbionItemIcon
                                                        size={28}
                                                        itemId={drop.itemId}
                                                        quality={drop.quality}
                                                    />
                                                    <span className="flex-1 truncate">
                                                        {isEs ? drop.nameEs : drop.nameEn}
                                                    </span>
                                                    <span className="font-semibold text-white">
                                                        {rate(drop.estimatedSilver)}
                                                    </span>
                                                </div>
                                            ))}
                                        </>
                                    )}
                                </div>
                                <ModeSwitch compact es={isEs} mode={viewMode} onChange={selectMode} />
                                <div className="mx-auto h-1 w-[45%] shrink-0 rounded-full bg-zinc-300" />
                            </div>
                        </div>
                    ) : (
                        <div key="tablet" className="companion-tablet endurance-glass">
                            <div className="flex h-full flex-col overflow-hidden rounded-[inherit] border-[3px] border-white/[0.14] bg-[linear-gradient(165deg,rgba(18,24,38,0.46),rgba(12,17,28,0.52))] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] [text-shadow:0_1px_2px_rgba(4,8,16,0.42)]">
                                {/* Landscape Tablet Header */}
                                <div className="flex shrink-0 items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-white/[0.045] px-3 py-2">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <EnduranceShieldMark size={20} />
                                        <div className="min-w-0">
                                            <div className="font-display text-[13px] font-bold leading-none text-white">
                                                Endurance
                                            </div>
                                            <div className="mt-0.5 truncate text-[9.5px] text-zinc-300">
                                                {zone || (isEs ? "Esperando zona" : "Waiting for zone")}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 text-[10px]">
                                        <span className="rounded-md border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 font-display font-bold text-white">
                                            {formatDurationHms(effectiveElapsedMs)}
                                        </span>
                                        <span
                                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${live ? "border-ice/35 bg-ice/15 text-ice" : "border-white/10 bg-white/5 text-zinc-300"}`}
                                        >
                                            <span
                                                className={`size-1.5 rounded-full ${live ? "bg-ice" : "bg-zinc-500"}`}
                                            />
                                            {live ? (isEs ? "En vivo" : "Live") : isEs ? "En espera" : "Idle"}
                                        </span>
                                    </div>
                                </div>

                                {/* Landscape 2-Column Second-Screen Dashboard */}
                                <div className="mt-2.5 grid min-h-0 flex-1 grid-cols-[1.15fr_1fr] gap-2.5">
                                    <div className="flex min-h-0 flex-col gap-2.5">
                                        <div className="grid grid-cols-3 divide-x divide-white/[0.08] rounded-xl border border-white/[0.1] bg-white/[0.045] py-2">
                                            <div className="px-2.5">
                                                <div className="text-[9px] text-zinc-300">
                                                    {isEs ? "Plata/h" : "Silver/h"}
                                                </div>
                                                <div className="font-display text-[15px] font-bold text-white">
                                                    {rate(silverPerHour)}
                                                </div>
                                            </div>
                                            <div className="px-2.5">
                                                <div className="text-[9px] text-zinc-400">
                                                    {isEs ? "Fama/h" : "Fame/h"}
                                                </div>
                                                <div className="font-display text-[15px] font-bold text-white">
                                                    {rate(famePerHour)}
                                                </div>
                                            </div>
                                            <div className="px-2.5">
                                                <div className="text-[9px] text-zinc-400">DPS</div>
                                                <div className="font-display text-[15px] font-bold text-white">
                                                    {formatCompactNum(
                                                        perSecond(session.damageDealt, effectiveElapsedMs),
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="rounded-xl border border-white/[0.1] bg-white/[0.045] p-2.5">
                                            <div className="mb-1 flex items-center justify-between text-[9.5px] font-semibold text-zinc-300">
                                                <span>{isEs ? "Ritmo de la sesión" : "Session pace"}</span>
                                                <span className="text-white">{rate(session.estimatedSilver)}</span>
                                            </div>
                                            <PreviewPaceChart silver={session.estimatedSilver} height={58} />
                                        </div>

                                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-white/[0.045]">
                                            <div className="border-b border-white/[0.08] px-2.5 py-1.5 text-[9.5px] font-semibold text-zinc-200">
                                                {isEs ? "Rendimiento del grupo" : "Party performance"}
                                            </div>
                                            <div className="flex flex-1 flex-col justify-center gap-1 p-2 text-[10px]">
                                                {!partyMembers.length ? (
                                                    <div className="text-center text-zinc-400">
                                                        {isEs
                                                            ? "Esperando actividad de grupo"
                                                            : "Waiting for party activity"}
                                                    </div>
                                                ) : (
                                                    partyMembers.slice(0, 3).map(p => {
                                                        const role = previewRoleMeta(p.role, isEs);
                                                        const val = p.value;
                                                        return (
                                                            <div
                                                                key={p.player_name}
                                                                className="relative flex items-center gap-1.5 overflow-hidden rounded-md px-1.5 py-1"
                                                            >
                                                                <span
                                                                    aria-hidden
                                                                    className="absolute inset-0 origin-left"
                                                                    style={{
                                                                        transform: `scaleX(${fraction(val, maxMetric)})`,
                                                                        background: role.tint,
                                                                    }}
                                                                />
                                                                <AlbionItemIcon
                                                                    size={18}
                                                                    itemId={p.weapon_id ?? ""}
                                                                    className="relative border-0"
                                                                />
                                                                <span className="relative flex-1 truncate font-medium text-white">
                                                                    {p.player_name}
                                                                </span>
                                                                <span
                                                                    className="relative text-[8.5px] font-bold"
                                                                    style={{ color: role.color }}
                                                                >
                                                                    {role.label}
                                                                </span>
                                                                <span className="relative font-semibold text-white">
                                                                    {formatCompactNum(val)}
                                                                </span>
                                                            </div>
                                                        );
                                                    })
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex min-h-0 flex-col gap-2.5">
                                        <div className="rounded-xl border border-white/[0.1] bg-white/[0.045] p-2.5">
                                            <div className="mb-1.5 flex items-center justify-between text-[9.5px] font-semibold text-zinc-200">
                                                <span>{isEs ? "Cofres y bolsas" : "Chests & bags"}</span>
                                                <span className="text-zinc-400">{totalChests}</span>
                                            </div>
                                            <div className="grid grid-cols-4 gap-1.5 text-center text-[9.5px]">
                                                {[
                                                    [isEs ? "V" : "G", session.chests.green, "#34D399"],
                                                    [isEs ? "A" : "B", session.chests.blue, "#8795b2"],
                                                    [isEs ? "M" : "P", session.chests.purple, "#C084FC"],
                                                    [isEs ? "D" : "Go", session.chests.gold, "#dfc184"],
                                                ].map(([lbl, cnt, col]) => (
                                                    <div
                                                        key={String(lbl)}
                                                        className="rounded-md border border-white/[0.07] bg-white/[0.04] py-1"
                                                    >
                                                        <div className="font-bold" style={{ color: String(col) }}>
                                                            {lbl}
                                                        </div>
                                                        <div className="font-display text-[12px] font-bold text-white">
                                                            {cnt}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-white/[0.045]">
                                            <div className="flex items-center justify-between border-b border-white/[0.08] px-2.5 py-1.5 text-[9.5px] font-semibold text-zinc-200">
                                                <span>{isEs ? "Botín en vivo" : "Live loot"}</span>
                                                <span className="text-zinc-400">{recentDrops.length}</span>
                                            </div>
                                            <div className="flex flex-1 flex-col gap-1.5 overflow-hidden p-2 text-[10px]">
                                                {!recentDrops.length ? (
                                                    <div className="flex flex-1 items-center justify-center text-center text-zinc-400">
                                                        {isEs ? "Sin botín reciente" : "No recent loot"}
                                                    </div>
                                                ) : (
                                                    recentDrops.slice(0, 4).map(drop => (
                                                        <div key={drop.id} className="flex items-center gap-1.5">
                                                            <AlbionItemIcon
                                                                size={22}
                                                                itemId={drop.itemId}
                                                                quality={drop.quality}
                                                            />
                                                            <span className="flex-1 truncate text-zinc-200">
                                                                {isEs ? drop.nameEs : drop.nameEn}
                                                            </span>
                                                            <span className="font-semibold text-white">
                                                                {rate(drop.estimatedSilver)}
                                                            </span>
                                                        </div>
                                                    ))
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                    <span className="text-xs text-zinc-300">
                        {isEs
                            ? previewDevice === "tablet"
                                ? "Vista previa · Tablet / Segundo monitor"
                                : "Vista previa · Móvil"
                            : previewDevice === "tablet"
                              ? "Preview · Tablet / Second monitor"
                              : "Preview · Phone"}
                    </span>
                </div>
            </div>
        </div>
    );
}
