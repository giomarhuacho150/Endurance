import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  BatteryFull,
  MapPin,
  Signal,
  ShieldCheck,
  Wifi,
  Copy,
  Power,
  QrCode,
  MonitorSmartphone,
  Sun,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { PandoraShieldMark } from "../components/TopNav";
import { SilverIcon } from "../components/icons/SilverIcon";
import { FameIcon } from "../components/icons/FameIcon";
import { formatCompactSilver } from "../lib/i18n";
import {
  computeHourlyRate,
  formatDurationHms,
  loadLiveSession,
  normalizeLiveSession,
  subscribeCombatLootUpdates,
  subscribeLanQrStatus,
  subscribeLiveSessionUpdates,
  type LiveSessionState,
} from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  CombatLootLiveUpdate,
  LanQrStatus,
  Language,
  MobileViewMode,
} from "../types/pandora";

interface MobileQrViewProps {
  language: Language;
  onNotify: (msg: string) => void;
}

const DEFAULT_LAN_PORT = 47920;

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

function formatCompactNum(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.trunc(v));
}

export function MobileQrView({ language, onNotify }: MobileQrViewProps) {
  const isEs = language === "es";
  const [status, setStatus] = useState<LanQrStatus>(EMPTY_STATUS);
  const [viewMode, setViewMode] = useState<MobileViewMode>("solo");
  const [keepAwake, setKeepAwake] = useState<boolean>(true);
  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedFirewall, setCopiedFirewall] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  // The local preview works even when LAN sharing is off.
  const [session, setSession] = useState<LiveSessionState>(() =>
    loadLiveSession(),
  );
  const [combatLoot, setCombatLoot] = useState<CombatLootLiveUpdate | null>(
    null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const copyUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyFwTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyUrlTimerRef.current) clearTimeout(copyUrlTimerRef.current);
      if (copyFwTimerRef.current) clearTimeout(copyFwTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getLanQrStatus()
      .then((st) => {
        if (!active) return;
        setStatus(st);
        if (st.view_mode) setViewMode(st.view_mode);
        if (typeof st.keep_screen_awake === "boolean") {
          setKeepAwake(st.keep_screen_awake);
        }
      })
      .catch(() => {
        /* ignore outside desktop runtime */
      });

    api
      .getLiveSessionState()
      .then((snap) => {
        if (active && snap) setSession(normalizeLiveSession(snap));
      })
      .catch(() => {
        /* ignore */
      });

    api
      .getCombatLootLiveState()
      .then((cl) => {
        if (active) setCombatLoot(cl);
      })
      .catch(() => {
        /* ignore */
      });

    let unlistenQr = () => {};
    let unlistenSession = () => {};
    let unlistenCombat = () => {};
    void subscribeLanQrStatus((next) => {
      if (!active) return;
      setStatus(next);
      if (next.view_mode) setViewMode(next.view_mode);
      if (typeof next.keep_screen_awake === "boolean") {
        setKeepAwake(next.keep_screen_awake);
      }
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenQr = fn;
      }
    });
    void subscribeLiveSessionUpdates((next) => {
      if (active) setSession(next);
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenSession = fn;
      }
    });
    void subscribeCombatLootUpdates((next) => {
      if (active) setCombatLoot(next);
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenCombat = fn;
      }
    });

    return () => {
      active = false;
      unlistenQr();
      unlistenSession();
      unlistenCombat();
    };
  }, []);

  useEffect(() => {
    const interval =
      session.status === "active" && session.startedAt ? 1_000 : 60_000;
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

  async function syncMobilePrefs(nextMode: MobileViewMode, nextAwake: boolean) {
    setViewMode(nextMode);
    setKeepAwake(nextAwake);
    try {
      const updated = await api.updateLanQrPrefs(nextMode, nextAwake);
      setStatus(updated);
    } catch {
      /* gracefully allow preview outside desktop runtime */
    }
  }

  async function handleToggle() {
    setBusy(true);
    try {
      if (status.running) {
        const next = await api.stopLanQr();
        setStatus(next);
        onNotify(
          isEs ? "Pantalla móvil desactivada." : "Mobile screen stopped.",
        );
      } else {
        const next = await api.startLanQr(language);
        setStatus(next);
        await api.updateLanQrPrefs(viewMode, keepAwake).catch(() => null);
        onNotify(
          isEs
            ? "Pantalla móvil lista. Escanea el QR con tu móvil."
            : "Mobile screen ready. Scan the QR code with your phone.",
        );
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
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

  const activePort = status.port ?? DEFAULT_LAN_PORT;
  const linuxFirewallCmd = `sudo ufw allow ${activePort}/tcp`;

  async function handleCopyFirewallCmd() {
    const ok = await copyToClipboard(linuxFirewallCmd);
    if (!ok) return;
    setCopiedFirewall(true);
    onNotify(isEs ? "Comando copiado." : "Command copied.");
    if (copyFwTimerRef.current) clearTimeout(copyFwTimerRef.current);
    copyFwTimerRef.current = setTimeout(() => setCopiedFirewall(false), 1800);
  }

  const qrImageSrc = status.qr_svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(status.qr_svg)}`
    : null;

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
  const silverPerHour = computeHourlyRate(
    session.estimatedSilver,
    effectiveElapsedMs,
  );
  const totalChests =
    session.chests.green +
    session.chests.blue +
    session.chests.purple +
    session.chests.gold;
  const recentDrops =
    session.recentPickups.length > 0
      ? session.recentPickups
      : session.highlightedLoot;
  const partyMembers = combatLoot?.in_party ? combatLoot.party_members : [];
  const maxPartyDmg = Math.max(1, ...partyMembers.map((m) => m.damage));
  const maxPartyHeal = Math.max(1, ...partyMembers.map((m) => m.healing));

  const famePerHour =
    effectiveElapsedMs === session.elapsedMs && session.famePerHour !== null
      ? session.famePerHour
      : computeHourlyRate(session.totalFame, effectiveElapsedMs);
  const modes = [
    ["solo", isEs ? "En solitario" : "Solo"],
    ["party", isEs ? "Grupo" : "Party"],
    ["loot", isEs ? "Botín" : "Loot"],
  ] as const;
  const zone = session.zoneName || combatLoot?.zone_name;
  const live = session.status === "active";
  const rate = (n: number | null) =>
    n === null ? "—" : formatCompactSilver(n, language);
  const modeLabel = isEs ? "Vista del móvil" : "Phone view";
  const copyLabel = isEs ? "Copiar enlace" : "Copy link";
  const phoneTime = new Date(nowMs).toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div className="wl-animate-fade flex min-h-[calc(100vh-120px)] items-center justify-center">
      <div className="grid w-full max-w-[1480px] grid-cols-1 items-center gap-y-10 lg:grid-cols-[1.24fr_1fr]">
        <section className="rounded-xl border border-white/[0.08] bg-[#111114] px-[clamp(22px,2.1vw,40px)]">
          <header className="flex items-center justify-between gap-3 border-b border-white/[0.08] py-5 2xl:py-7">
            <div>
              <h2 className="text-[22px] font-semibold 2xl:text-[26px]">
                {isEs ? "Pantalla móvil" : "Mobile display"}
              </h2>
              <p className="mt-1 flex items-center gap-2 text-[12px] text-zinc-400">
                <span
                  className={
                    "size-1.5 rounded-full " +
                    (status.running ? "bg-[#52B788]" : "bg-zinc-500")
                  }
                />
                {isEs ? "Red local" : "Local network"} · {statusText}
              </p>
            </div>
            <button
              type="button"
              className={
                (status.running ? "wl-btn-secondary" : "wl-gold-action") +
                " flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5 text-[13px]"
              }
              disabled={busy}
              onClick={handleToggle}
            >
              <Power size={15} />
              {status.running
                ? isEs
                  ? "Desactivar"
                  : "Turn off"
                : isEs
                  ? "Activar pantalla móvil"
                  : "Enable mobile display"}
            </button>
          </header>
          <div className="flex items-center gap-6 py-6 2xl:gap-9 2xl:py-9">
            {status.running && qrImageSrc ? (
              <img
                className="aspect-square w-[clamp(176px,16vw,264px)] shrink-0 rounded-xl bg-white"
                src={qrImageSrc}
                alt={isEs ? "Código QR de Pandora" : "Pandora QR code"}
              />
            ) : (
              <div className="relative grid aspect-square w-[clamp(176px,16vw,264px)] shrink-0 place-items-center rounded-xl bg-[#09090B]">
                <QrCode
                  className="size-[55%] text-zinc-600"
                  strokeWidth={1.15}
                />
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    style={{ transform: "rotate(" + i * 90 + "deg)" }}
                    className="absolute inset-4 before:absolute before:top-0 before:left-0 before:size-6 before:rounded-tl-lg before:border-t-2 before:border-l-2 before:border-zinc-400"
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
              <p className="mt-2 text-[13px] leading-relaxed text-zinc-400 2xl:text-sm">
                {status.running
                  ? isEs
                    ? "Abre la cámara del móvil desde la misma red Wi-Fi que tu PC."
                    : "Open your phone camera on the same Wi-Fi network as your PC."
                  : isEs
                    ? "Conecta el móvil y el PC a la misma red. Activa la pantalla móvil para generar el código QR."
                    : "Connect your phone and PC to the same network. Enable the mobile display to get a QR code."}
              </p>
              {status.running && status.url && (
                <div className="mt-4 flex min-w-0 items-center gap-2">
                  <input
                    readOnly
                    aria-label={isEs ? "Enlace temporal" : "Temporary link"}
                    value={status.url}
                    onFocus={(e) => e.target.select()}
                    className="wl-input h-9 min-w-0 flex-1 rounded-lg px-2.5"
                  />
                  <button
                    type="button"
                    aria-label={copyLabel}
                    title={copyLabel}
                    className="wl-btn-secondary rounded-lg p-2.5"
                    onClick={handleCopyUrl}
                  >
                    {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
              )}
              <span className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-zinc-300">
                <ShieldCheck size={14} />
                {isEs
                  ? "Solo lectura · Enlace temporal"
                  : "Read only · Temporary link"}
              </span>
            </div>
          </div>
          {status.error && (
            <p className="pb-3 text-xs text-[#D9535F]" role="alert">
              {status.error}
            </p>
          )}
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.08] py-4 2xl:py-5">
            <span className="flex items-center gap-2.5 text-[13px] font-medium">
              <MonitorSmartphone size={16} className="text-zinc-400" />
              {modeLabel}
            </span>
            <div
              className="flex gap-0.5 rounded-lg bg-[#09090B] p-1"
              role="group"
              aria-label={modeLabel}
            >
              {modes.map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={viewMode === id}
                  className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 hover:text-white aria-pressed:bg-[#16161A] aria-pressed:text-white 2xl:px-5"
                  onClick={() => void syncMobilePrefs(id, keepAwake)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="flex w-full items-center gap-2.5 border-t border-white/[0.08] py-4 text-[13px] font-medium 2xl:py-5"
            role="switch"
            aria-checked={keepAwake}
            onClick={() => void syncMobilePrefs(viewMode, !keepAwake)}
          >
            <Sun size={16} className="text-zinc-400" />
            {isEs ? "Mantener la pantalla encendida" : "Keep screen awake"}
            <span
              className={
                "ml-auto flex h-5 w-9 items-center rounded-full p-0.5 " +
                (keepAwake ? "bg-white" : "bg-zinc-700")
              }
            >
              <span
                className={
                  "wl-slide size-4 rounded-full bg-[#111114] " +
                  (keepAwake ? "[transform:translateX(1rem)]" : "")
                }
              />
            </span>
          </button>
          <button
            className="flex w-full items-center gap-2.5 border-t border-white/[0.08] py-4 text-[13px] text-zinc-400 hover:text-white 2xl:py-5"
            type="button"
            onClick={() => setHelpOpen(!helpOpen)}
            aria-expanded={helpOpen}
          >
            <Wifi size={16} />
            {isEs ? "Red y conexión" : "Network and connection"}
            <span className="ml-auto text-xs">
              {status.lan_ip
                ? status.lan_ip + ":" + activePort
                : "TCP " + activePort}
            </span>
            <ChevronDown
              className={
                "wl-slide " + (helpOpen ? "[transform:rotate(180deg)]" : "")
              }
              size={15}
            />
          </button>
          {helpOpen && (
            <div className="wl-animate-card space-y-3 pb-5 text-xs leading-relaxed text-zinc-400">
              <p>
                {isEs
                  ? "Al desactivar la pantalla se anula el enlace. Si el móvil no conecta, permite Pandora en redes privadas en el firewall de Windows."
                  : "Turning the display off invalidates the link. If the connection fails, allow Pandora on private networks in Windows Firewall."}
              </p>
              <div className="flex items-center gap-3">
                <span>Linux · UFW</span>
                <code>{linuxFirewallCmd}</code>
                <button
                  type="button"
                  className="wl-btn-secondary rounded-md p-1.5"
                  aria-label={isEs ? "Copiar comando" : "Copy command"}
                  onClick={handleCopyFirewallCmd}
                >
                  {copiedFirewall ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            </div>
          )}
        </section>

        <div className="flex flex-col items-center gap-3">
          <div className="companion-phone">
            <div className="flex h-full flex-col overflow-hidden rounded-[inherit] border-[5px] border-black bg-[#09090B] px-[7%] pb-2">
              <div
                aria-hidden
                className="relative flex h-[8%] shrink-0 items-center justify-between text-[11px] font-semibold"
              >
                <span className="pl-2">{phoneTime}</span>
                <div className="absolute left-1/2 flex h-5 w-[32%] -translate-x-1/2 items-center justify-end rounded-full bg-black pr-2">
                  <span className="size-2 rounded-full bg-[#171924] ring-1 ring-white/10" />
                </div>
                <span className="flex items-center gap-1">
                  <Signal size={12} />
                  <Wifi size={12} />
                  <BatteryFull size={15} />
                </span>
              </div>
              <div className="flex h-[10%] shrink-0 items-center gap-2">
                <PandoraShieldMark size={26} />
                <span className="font-display text-[17px] font-bold">
                  Pandora
                </span>
                <span className="ml-auto flex items-center gap-1.5 text-[10px] text-zinc-400">
                  <span
                    className={
                      "size-1.5 rounded-full " +
                      (live ? "bg-[#52B788]" : "bg-zinc-600")
                    }
                  />
                  {live
                    ? isEs
                      ? "En vivo"
                      : "Live"
                    : isEs
                      ? "En espera"
                      : "Idle"}
                </span>
              </div>
              <div className="flex h-[20%] shrink-0 flex-col justify-center border-y border-white/[0.08]">
                <span className="flex items-center gap-1.5 text-[12px] text-zinc-400">
                  <MapPin size={13} className="shrink-0" />
                  <span className="truncate">
                    {zone || (isEs ? "Esperando zona" : "Waiting for zone")}
                  </span>
                </span>
                <div className="font-display mt-1 text-[clamp(34px,5vh,46px)] leading-tight font-semibold">
                  {formatDurationHms(effectiveElapsedMs)}
                </div>
              </div>
              <div className="flex h-[20%] shrink-0 items-center justify-between gap-2 border-b border-white/[0.08]">
                <div>
                  <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <SilverIcon width="15" height="15" />
                    {isEs ? "Plata/h" : "Silver/h"}
                  </span>
                  <p className="font-display mt-1 text-[clamp(22px,3.2vh,29px)] font-bold text-[#D4B475]">
                    {rate(silverPerHour)}
                  </p>
                </div>
                <div>
                  <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <FameIcon width="15" height="15" />
                    {isEs ? "Fama/h" : "Fame/h"}
                  </span>
                  <p className="font-display mt-1 text-[clamp(22px,3.2vh,29px)] font-semibold">
                    {rate(famePerHour)}
                  </p>
                </div>
              </div>
              <div
                key={viewMode}
                className="wl-animate-fade flex min-h-0 flex-1 flex-col justify-evenly text-[12px]"
              >
                {viewMode === "solo" ? (
                  <>
                    {[
                      [
                        isEs ? "Plata total" : "Total silver",
                        session.estimatedSilver,
                      ],
                      [isEs ? "Fama total" : "Total fame", session.totalFame],
                      [isEs ? "Cofres abiertos" : "Chests opened", totalChests],
                      [
                        isEs ? "Daño infligido" : "Damage dealt",
                        session.damageDealt,
                      ],
                    ].map(([label, n]) => (
                      <div
                        className="flex items-center justify-between text-zinc-400"
                        key={label}
                      >
                        <span>{label}</span>
                        <strong className="font-display text-[15px] text-zinc-100">
                          {rate(Number(n))}
                        </strong>
                      </div>
                    ))}
                  </>
                ) : viewMode === "party" ? (
                  <>
                    {!partyMembers.length && (
                      <span className="text-center text-zinc-400">
                        {isEs ? "Esperando al grupo" : "Waiting for party"}
                      </span>
                    )}
                    {partyMembers.slice(0, 4).map((p) => (
                      <div
                        key={p.player_name}
                        className="flex items-center gap-2"
                      >
                        <span className="w-24 truncate">{p.player_name}</span>
                        <span className="flex-1 space-y-1">
                          <span
                            className="block h-1 rounded-sm bg-zinc-400"
                            style={{
                              width: (100 * p.damage) / maxPartyDmg + "%",
                            }}
                          />
                          <span
                            className="block h-1 rounded-sm bg-zinc-600"
                            style={{
                              width: (100 * p.healing) / maxPartyHeal + "%",
                            }}
                          />
                        </span>
                        {formatCompactNum(p.damage)}
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    {!recentDrops.length && (
                      <span className="text-center text-zinc-400">
                        {isEs ? "Sin botín reciente" : "No recent loot"}
                      </span>
                    )}
                    {recentDrops.slice(0, 3).map((drop) => (
                      <div key={drop.id} className="flex items-center gap-2">
                        <AlbionItemIcon
                          size={28}
                          itemId={drop.itemId}
                          quality={drop.quality}
                        />
                        <span className="flex-1 truncate">
                          {isEs ? drop.nameEs : drop.nameEn}
                        </span>
                        {rate(drop.estimatedSilver)}
                      </div>
                    ))}
                  </>
                )}
              </div>
              <div className="flex shrink-0 justify-between border-t border-white/[0.08] py-3 text-[10px] font-semibold">
                {modes.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={id === viewMode}
                    className="text-zinc-500 hover:text-white aria-pressed:text-white"
                    onClick={() => void syncMobilePrefs(id, keepAwake)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="mx-auto h-1 w-[45%] shrink-0 rounded-full bg-zinc-300" />
            </div>
          </div>
          <span className="text-xs text-zinc-500">
            {isEs ? "Vista previa" : "Preview"}
          </span>
        </div>
      </div>
    </div>
  );
}
