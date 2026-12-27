import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Power,
  QrCode,
  Smartphone,
  Sun,
} from "lucide-react";
import { Panel } from "../components/ui";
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

  // Live telemetry feeding the Left Column Smartphone Preview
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
    if (viewMode === "party" || session.status !== "active" || !session.startedAt) {
      return;
    }
    setNowMs(Date.now());
    let timer: ReturnType<typeof setInterval> | null = null;
    const startTick = () => {
      if (timer !== null) return;
      timer = setInterval(() => setNowMs(Date.now()), 1_000);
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
  }, [viewMode, session.status, session.startedAt]);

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

  const modeOptions: { id: MobileViewMode; label: string }[] = [
    { id: "solo", label: isEs ? "Farmeo Solo" : "Solo Farming" },
    { id: "party", label: isEs ? "CombatLoot Grupo" : "Party CombatLoot" },
    { id: "loot", label: isEs ? "Solo Botín" : "Loot Only" },
  ];

  return (
    <div className="flex min-h-[calc(100vh-120px)] w-full items-center py-6">
      {/* Spacious Full-Width 2-Column Matte-Black Layout */}
      <div className="grid w-full grid-cols-1 items-center gap-8 lg:grid-cols-12 xl:gap-10">
        {/* LEFT COLUMN (5 cols): Live Smartphone OLED Preview with Subtle Ambient Backlight */}
        <div className="relative flex flex-col items-center lg:col-span-5">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-1/2 -z-0 h-[560px] w-[440px] -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{
              background:
                "radial-gradient(ellipse 62% 58% at 50% 48%, rgba(212, 180, 117, 0.085) 0%, rgba(255, 255, 255, 0.025) 42%, transparent 72%)",
            }}
          />

          <div className="relative z-10 w-full max-w-[356px] rounded-[38px] border-[5px] border-zinc-700/85 bg-[#050507] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_28px_72px_rgba(0,0,0,0.86)] ring-1 ring-white/[0.11]">
            {/* Subtle hardware speaker pill */}
            <div className="mx-auto mb-3 h-1.5 w-16 rounded-full bg-zinc-700/90" />

            {/* OLED Mobile HUD Screen */}
            <div className="flex h-[518px] flex-col gap-2.5 overflow-hidden rounded-[24px] border border-white/[0.07] bg-[#09090B] p-3 text-zinc-100">
              {/* Mobile Top Bar */}
              <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#111113] px-3 py-2">
                <div className="min-w-0">
                  <div className="font-display text-[13.5px] font-bold tracking-tight text-white">
                    Pandora
                  </div>
                  <div className="truncate text-[10px] text-zinc-500">
                    {session.zoneName ||
                      combatLoot?.zone_name ||
                      (isEs ? "Red local · En vivo" : "Local Wi-Fi · Live")}
                  </div>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    session.status === "active" || status.running
                      ? "border-[#52B788]/30 bg-[#52B788]/10 text-[#52B788]"
                      : "border-white/[0.08] bg-white/[0.04] text-zinc-400"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      session.status === "active" || status.running
                        ? "bg-[#52B788]"
                        : "bg-zinc-500"
                    }`}
                  />
                  {session.status === "active"
                    ? isEs
                      ? "Conectado"
                      : "Live"
                    : isEs
                      ? "En espera"
                      : "Standby"}
                </span>
              </div>

              {/* Synced Mobile Tabs Indicator */}
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.08] bg-[#111113] p-0.5 text-[10px] font-semibold">
                {modeOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void syncMobilePrefs(opt.id, keepAwake)}
                    className={`truncate rounded-md px-1.5 py-1 transition-colors ${
                      viewMode === opt.id
                        ? "bg-zinc-100 text-zinc-950"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {opt.id === "solo"
                      ? isEs
                        ? "Solo"
                        : "Solo"
                      : opt.id === "party"
                        ? isEs
                          ? "Grupo"
                          : "Party"
                        : isEs
                          ? "Botín"
                          : "Loot"}
                  </button>
                ))}
              </div>

              {/* Dynamic Screen Body per Mode */}
              <div className="flex flex-1 flex-col gap-2.5 overflow-hidden">
                {viewMode === "solo" && (
                  <>
                    {/* Minimal OLED Hero Silver Readout */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#111113] px-3.5 py-3">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] font-medium text-zinc-500">
                          {isEs ? "Plata estimada" : "Estimated silver"}
                        </span>
                        <span className="tabular-nums text-[10.5px] font-medium text-zinc-400">
                          {silverPerHour === null ? "—" : `${formatCompactSilver(silverPerHour, language)}/h`}
                        </span>
                      </div>
                      <div className="font-display tabular-nums mt-1 text-[24px] font-bold leading-none tracking-tight text-[#D4B475]">
                        {formatCompactSilver(session.estimatedSilver, language)}
                      </div>
                      <div className="mt-2.5 grid grid-cols-3 divide-x divide-white/[0.06] border-t border-white/[0.06] pt-2">
                        <div className="pr-2">
                          <div className="text-[9.5px] text-zinc-500">
                            {isEs ? "Tiempo" : "Timer"}
                          </div>
                          <div className="font-display tabular-nums mt-0.5 text-[12px] font-semibold text-zinc-100">
                            {formatDurationHms(effectiveElapsedMs)}
                          </div>
                        </div>
                        <div className="px-2">
                          <div className="text-[9.5px] text-zinc-500">
                            {isEs ? "Mazmorras" : "Dungeons"}
                          </div>
                          <div className="font-display tabular-nums mt-0.5 text-[12px] font-semibold text-zinc-100">
                            {session.dungeonsCompleted}
                          </div>
                        </div>
                        <div className="pl-2">
                          <div className="text-[9.5px] text-zinc-500">
                            {isEs ? "Cofres" : "Chests"}
                          </div>
                          <div className="font-display tabular-nums mt-0.5 text-[12px] font-semibold text-zinc-100">
                            {totalChests}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Minimal Monochrome Chest Breakdown Strip */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#111113] px-3 py-2.5">
                      <div className="mb-2 flex items-center justify-between text-[10px] font-medium text-zinc-400">
                        <span>{isEs ? "Cofres abiertos" : "Chests opened"}</span>
                        <span className="tabular-nums text-zinc-500">
                          {totalChests}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 divide-x divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#0D0D10] py-1.5 text-center">
                        {[
                          { lbl: isEs ? "Verde" : "Green", val: session.chests.green },
                          { lbl: isEs ? "Azul" : "Blue", val: session.chests.blue },
                          { lbl: isEs ? "Morado" : "Purple", val: session.chests.purple },
                          { lbl: isEs ? "Dorado" : "Gold", val: session.chests.gold },
                        ].map((ch) => (
                          <div key={ch.lbl} className="px-1">
                            <div className="truncate text-[9px] text-zinc-500">
                              {ch.lbl}
                            </div>
                            <div className="font-display tabular-nums mt-0.5 text-[13px] font-semibold text-zinc-100">
                              {ch.val}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Recent Drops */}
                    <div className="flex-1 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]">
                      <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2 text-[10.5px] font-semibold text-zinc-300">
                        <span>
                          {isEs ? "Drops recientes" : "Recent drops"}
                        </span>
                        <span className="tabular-nums text-zinc-500">
                          {recentDrops.length}
                        </span>
                      </div>
                      <div className="divide-y divide-white/[0.05]">
                        {recentDrops.length === 0 ? (
                          <div className="px-3 py-6 text-center text-[11px] text-zinc-500">
                            {isEs
                              ? "Tus drops aparecerán aquí en vivo."
                              : "Your live drops will appear here."}
                          </div>
                        ) : (
                          recentDrops.slice(0, 4).map((drop) => (
                            <div
                              key={drop.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-[11px]"
                            >
                              <span className="truncate font-medium text-zinc-200">
                                {isEs ? drop.nameEs : drop.nameEn}{" "}
                                <span className="text-zinc-500">
                                  ×{drop.quantity}
                                </span>
                              </span>
                              <span className="tabular-nums shrink-0 font-semibold text-[#D4B475]">
                                {drop.estimatedSilver > 0
                                  ? formatCompactSilver(
                                      drop.estimatedSilver,
                                      language,
                                    )
                                  : "—"}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </>
                )}

                {viewMode === "party" && (
                  <div className="flex-1 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]">
                    <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2 text-[10.5px] font-semibold text-zinc-300">
                      <span>
                        {isEs ? "Resumen del grupo" : "Party summary"}
                      </span>
                      <span className="tabular-nums text-zinc-500">
                        {partyMembers.length}{" "}
                        {isEs ? "jugadores" : "players"}
                      </span>
                    </div>
                    {partyMembers.length === 0 ? (
                      <div className="px-4 py-12 text-center text-[11.5px] leading-relaxed text-zinc-500">
                        {isEs
                          ? "Cuando detectes combate en grupo en CombatLoot, verás aquí daño, curación y botín por jugador."
                          : "When party combat is detected in CombatLoot, live damage, healing, and loot per player appear here."}
                      </div>
                    ) : (
                      <div className="divide-y divide-white/[0.06]">
                        {partyMembers.slice(0, 5).map((m) => (
                          <div key={m.player_name} className="space-y-1.5 p-2.5">
                            <div className="flex items-center justify-between text-[11.5px]">
                              <span className="truncate font-semibold text-zinc-100">
                                {m.player_name}
                              </span>
                              <span className="tabular-nums text-[10px] text-zinc-500">
                                {m.looted_items.length}{" "}
                                {isEs ? "botín" : "loot"}
                              </span>
                            </div>
                            {m.damage > 0 && (
                              <div className="flex items-center gap-2 text-[10px]">
                                <span className="tabular-nums w-12 font-semibold text-zinc-200">
                                  {formatCompactNum(m.damage)}
                                </span>
                                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                                  <div
                                    className="h-full rounded-full bg-zinc-200"
                                    style={{
                                      width: `${Math.max(10, Math.round((m.damage / maxPartyDmg) * 100))}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            )}
                            {m.healing > 0 && (
                              <div className="flex items-center gap-2 text-[10px]">
                                <span className="tabular-nums w-12 font-semibold text-zinc-400">
                                  {formatCompactNum(m.healing)}
                                </span>
                                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                                  <div
                                    className="h-full rounded-full bg-zinc-500"
                                    style={{
                                      width: `${Math.max(10, Math.round((m.healing / maxPartyHeal) * 100))}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {viewMode === "loot" && (
                  <>
                    <div className="grid grid-cols-2 divide-x divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]">
                      <div className="p-3">
                        <div className="text-[10px] text-zinc-500">
                          {isEs ? "Plata estimada" : "Estimated silver"}
                        </div>
                        <div className="font-display tabular-nums mt-0.5 text-[18px] font-bold text-[#D4B475]">
                          {formatCompactSilver(
                            session.estimatedSilver,
                            language,
                          )}
                        </div>
                      </div>
                      <div className="p-3">
                        <div className="text-[10px] text-zinc-500">
                          {isEs ? "Ritmo actual" : "Current rate"}
                        </div>
                        <div className="font-display tabular-nums mt-0.5 text-[18px] font-bold text-zinc-100">
                          {silverPerHour === null ? "—" : `${formatCompactSilver(silverPerHour, language)}/h`}
                        </div>
                      </div>
                    </div>

                    <div className="flex-1 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]">
                      <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2 text-[10.5px] font-semibold text-zinc-300">
                        <span>
                          {isEs ? "Botín de la sesión" : "Session loot feed"}
                        </span>
                        <span className="tabular-nums text-zinc-500">
                          {recentDrops.length}
                        </span>
                      </div>
                      <div className="divide-y divide-white/[0.05]">
                        {recentDrops.length === 0 ? (
                          <div className="px-3 py-12 text-center text-[11px] text-zinc-500">
                            {isEs
                              ? "Modo enfocado en botín. Recoge objetos en Albion para ver el feed en tiempo real."
                              : "Loot-focused view. Pick up items in Albion to see the live feed."}
                          </div>
                        ) : (
                          recentDrops.slice(0, 7).map((drop) => (
                            <div
                              key={drop.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-[11px]"
                            >
                              <span className="truncate font-medium text-zinc-200">
                                {isEs ? drop.nameEs : drop.nameEn}{" "}
                                <span className="text-zinc-500">
                                  ×{drop.quantity}
                                </span>
                              </span>
                              <span className="tabular-nums shrink-0 font-semibold text-[#D4B475]">
                                {drop.estimatedSilver > 0
                                  ? formatCompactSilver(
                                      drop.estimatedSilver,
                                      language,
                                    )
                                  : "—"}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Tiny OLED Footer */}
              <div className="flex items-center justify-between px-1 text-[9.5px] text-zinc-600">
                <span>{isEs ? "Solo lectura" : "Read-only"}</span>
                {keepAwake && (
                  <span className="inline-flex items-center gap-1 text-zinc-500">
                    <Sun className="h-2.5 w-2.5" />
                    <span>{isEs ? "Pantalla activa" : "Screen awake"}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="relative z-10 mt-3 inline-flex items-center gap-1.5 text-[11.5px] text-zinc-500">
            <Smartphone className="h-3.5 w-3.5" />
            <span>
              {isEs
                ? "Vista previa en vivo sincronizada con tu móvil"
                : "Live preview synced with your phone"}
            </span>
          </div>
        </div>

        {/* RIGHT COLUMN (7 cols): Connection & Quick Controls */}
        <Panel className="overflow-hidden lg:col-span-7">
          {/* Status + Single Primary Power Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D0D10] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  status.running ? "bg-[#52B788]" : "bg-zinc-600"
                }`}
              />
              <div>
                <div className="text-[13.5px] font-semibold text-zinc-100">
                  {statusText}
                </div>
                <div className="text-[11.5px] text-zinc-500">
                  {status.running
                    ? isEs
                      ? "Escanea el QR desde tu móvil en el mismo Wi-Fi"
                      : "Scan the QR from your phone on the same Wi-Fi"
                    : isEs
                      ? "Conecta tu móvil sin instalar aplicaciones"
                      : "Connect your phone without installing any app"}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggle()}
              className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-[13px] transition-all active:scale-[0.98] disabled:opacity-50 ${
                status.running ? "wl-btn-secondary" : "wl-btn-primary"
              }`}
            >
              <Power className="h-4 w-4" />
              <span>
                {status.running
                  ? isEs
                    ? "Desactivar"
                    : "Turn off"
                  : isEs
                    ? "Activar pantalla móvil"
                    : "Enable mobile screen"}
              </span>
            </button>
          </div>

          {/* Compact 3-Step Visual Strip */}
          <div className="grid grid-cols-3 divide-x divide-white/[0.07] border-b border-white/[0.08] bg-[#0D0D10]/55 text-[12px]">
            {[
              {
                num: "1",
                label: isEs ? "Activa" : "Enable",
                done: status.running,
                active: !status.running,
              },
              {
                num: "2",
                label: isEs ? "Escanea" : "Scan",
                done: status.running && status.connected_clients > 0,
                active: status.running && status.connected_clients === 0,
              },
              {
                num: "3",
                label: isEs ? "Juega" : "Play",
                done:
                  status.running &&
                  status.connected_clients > 0 &&
                  session.status === "active",
                active: status.running && status.connected_clients > 0,
              },
            ].map((step) => (
              <div
                key={step.num}
                className="flex items-center justify-center gap-2 px-3 py-2.5"
              >
                <span
                  className={`tabular-nums flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold leading-none ${
                    step.done
                      ? "border-[#52B788]/40 bg-[#52B788]/15 text-[#52B788]"
                      : step.active
                        ? "border-white/30 bg-zinc-100 text-zinc-950"
                        : "border-white/[0.1] bg-white/[0.04] text-zinc-500"
                  }`}
                >
                  {step.done ? <Check className="h-3 w-3" /> : step.num}
                </span>
                <span
                  className={`font-medium ${
                    step.done || step.active ? "text-zinc-100" : "text-zinc-500"
                  }`}
                >
                  {step.num}. {step.label}
                </span>
              </div>
            ))}
          </div>

          {/* QR Code Stage (or Quiet Standby Prompt) */}
          <div className="border-b border-white/[0.08] px-6 py-6">
            {status.running && qrImageSrc ? (
              <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-6">
                <div className="shrink-0 rounded-xl border border-white/[0.14] bg-white p-3 shadow-[0_14px_38px_rgba(0,0,0,0.6)]">
                  <img
                    src={qrImageSrc}
                    alt={isEs ? "Código QR de Pandora" : "Pandora QR code"}
                    className="h-48 w-48 select-none"
                    draggable={false}
                  />
                </div>

                <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
                  <div className="space-y-1">
                    <div className="text-[15px] font-semibold text-zinc-100">
                      {isEs ? "Listo para escanear" : "Ready to scan"}
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-zinc-400">
                      {isEs
                        ? "Apunta con la cámara de tu teléfono conectado al mismo Wi-Fi. La sesión se actualiza sola en tiempo real."
                        : "Point your phone camera on the same Wi-Fi network. Telemetry streams live automatically."}
                    </p>
                  </div>

                  {status.url && (
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-[12.5px]"
                    >
                      {copiedUrl ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#52B788]" />
                          <span>{isEs ? "Enlace copiado" : "Link copied"}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5 text-zinc-400" />
                          <span>{isEs ? "Copiar enlace" : "Copy link"}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-4 py-2">
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#161619] text-zinc-400">
                  <QrCode className="h-7 w-7" />
                </div>
                <div className="space-y-1">
                  <div className="text-[14.5px] font-semibold text-zinc-100">
                    {isEs
                      ? "Tu teléfono como segunda pantalla"
                      : "Use your phone as a second screen"}
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-zinc-400">
                    {isEs
                      ? "Pulsa «Activar pantalla móvil» para generar un código QR seguro de solo lectura en tu Wi-Fi."
                      : "Click «Enable mobile screen» to generate a secure read-only QR code on your Wi-Fi."}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Quick Controls: View Mode Selector + Wake Lock Toggle */}
          <div className="divide-y divide-white/[0.06] px-6 py-2">
            {/* Mode Selector Synced to LAN Page */}
            <div className="space-y-2.5 py-4">
              <div>
                <div className="text-[13.5px] font-medium text-zinc-100">
                  {isEs ? "Modo de vista móvil" : "Mobile view mode"}
                </div>
                <div className="mt-0.5 text-[12px] text-zinc-500">
                  {isEs
                    ? "Se sincroniza al instante con el teléfono conectado y la vista previa."
                    : "Syncs instantly to the connected phone and live preview."}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                {modeOptions.map((opt) => {
                  const active = viewMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void syncMobilePrefs(opt.id, keepAwake)}
                      className={`rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition-colors ${
                        active
                          ? "bg-zinc-100 text-zinc-950"
                          : "text-zinc-400 hover:text-zinc-100"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Keep Screen Awake */}
            <div className="flex items-center justify-between gap-4 py-4">
              <div>
                <div className="text-[13.5px] font-medium text-zinc-100">
                  {isEs
                    ? "Mantener pantalla encendida"
                    : "Keep screen awake"}
                </div>
                <div className="mt-0.5 text-[12px] text-zinc-500">
                  {isEs
                    ? "Evita que la pantalla del teléfono se apague mientras juegas"
                    : "Prevents your phone screen from turning off while you play"}
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-label={
                  isEs ? "Mantener pantalla encendida" : "Keep screen awake"
                }
                aria-checked={keepAwake}
                onClick={() => void syncMobilePrefs(viewMode, !keepAwake)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                  keepAwake
                    ? "border-white/25 bg-zinc-100"
                    : "border-white/[0.14] bg-[#161619]"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                    keepAwake
                      ? "translate-x-5.5 bg-[#09090B]"
                      : "translate-x-1 bg-zinc-400"
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Collapsed Troubleshooting Drawer (strictly hides raw http://192.168... URL & port 47920 inside) */}
          <div className="border-t border-white/[0.08] bg-[#0D0D10]">
            <button
              type="button"
              onClick={() => setHelpOpen((prev) => !prev)}
              aria-expanded={helpOpen}
              className="flex w-full items-center justify-between gap-2 px-6 py-3 text-left text-[12.5px] font-medium text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <span>
                {isEs ? "¿No carga en el móvil?" : "Not loading on your phone?"}
              </span>
              {helpOpen ? (
                <ChevronUp className="h-4 w-4 text-zinc-500" />
              ) : (
                <ChevronDown className="h-4 w-4 text-zinc-500" />
              )}
            </button>

            {helpOpen && (
              <div className="space-y-3 border-t border-white/[0.07] px-6 py-4 text-[12.5px] text-zinc-300">
                {status.url && (
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-medium text-zinc-400">
                      {isEs ? "Dirección local directa" : "Direct local address"}
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="code-mono flex-1 overflow-x-auto rounded-md border border-white/[0.08] bg-[#09090B] px-3 py-2 text-[11.5px] text-zinc-200">
                        {status.url}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyUrl()}
                        className="wl-btn-secondary inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-2 text-[12px]"
                      >
                        {copiedUrl ? (
                          <Check className="h-3.5 w-3.5 text-[#52B788]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                        <span>{isEs ? "Copiar" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                )}

                <p className="leading-relaxed text-zinc-400">
                  {isEs
                    ? `Asegúrate de que tu PC y móvil estén en el mismo Wi-Fi. Si tu firewall bloquea la conexión, permite el puerto TCP ${activePort} una sola vez:`
                    : `Make sure your PC and phone share the same Wi-Fi. If your firewall blocks the connection, allow TCP port ${activePort} once:`}
                </p>

                <div className="flex items-center gap-2">
                  <code className="code-mono flex-1 overflow-x-auto rounded-md border border-white/[0.08] bg-[#09090B] px-3 py-2 text-[12px] text-zinc-200">
                    {linuxFirewallCmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyFirewallCmd()}
                    className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-2 text-[12px]"
                  >
                    {copiedFirewall ? (
                      <Check className="h-3.5 w-3.5 text-[#52B788]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-zinc-400" />
                    )}
                    <span>{isEs ? "Copiar" : "Copy"}</span>
                  </button>
                </div>

                <p className="text-[12px] text-zinc-500">
                  {isEs
                    ? `Windows: permite Pandora en red privada (puerto TCP ${activePort}) en el Firewall de Windows.`
                    : `Windows: allow Pandora on private networks (TCP port ${activePort}) in Windows Firewall.`}
                </p>
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
