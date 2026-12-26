import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Globe,
  MapPin,
  Pencil,
  RefreshCw,
  RotateCcw,
  Shield,
  Swords,
  Trophy,
  X,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { ChestIcon } from "../components/ChestIcon";
import { Panel } from "../components/ui";
import { playerInitials, resolvePlayerAvatar } from "../lib/avatar";
import {
  formatCompactFame,
  formatCompactSilver,
  formatSilver,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import {
  computeSilverPerHour,
  createIdleLiveSession,
  formatDurationHms,
  hasLiveSessionActivity,
  loadLiveSession,
  normalizeLiveSession,
  saveLiveSession,
  subscribeListenerStatus,
  subscribeLiveSessionUpdates,
  type ChestRarity,
  type LiveSessionState,
} from "../lib/session";
import { api } from "../lib/tauri";
import {
  computeTopWeapons,
  fallbackShortWeaponName,
  shortenWeaponName,
} from "../lib/weapons";
import type {
  AlbionServer,
  AppConfig,
  Language,
  ListenerStatusPayload,
  PlayerProfileSnapshot,
} from "../types/pandora";

interface HomeViewProps {
  language: Language;
  config: AppConfig;
  activeServer: AlbionServer;
  playerSnapshot: PlayerProfileSnapshot | null;
  syncingPlayer: boolean;
  onSyncPlayer: (
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
    options?: { silentErrorToast?: boolean },
  ) => Promise<SyncPlayerResult>;
  onOpenSettings?: () => void;
  onNotify: (msg: string) => void;
}

interface ChestMeta {
  key: ChestRarity;
  labelEs: string;
  labelEn: string;
  color: string;
  accent: string;
  barCls: string;
  textCls: string;
}

const CHEST_RARITIES: ChestMeta[] = [
  {
    key: "green",
    labelEs: "Verde",
    labelEn: "Green",
    color: "#34D399",
    accent: "#6EE7B7",
    barCls: "bg-gradient-to-r from-emerald-500 to-emerald-300",
    textCls: "text-emerald-300",
  },
  {
    key: "blue",
    labelEs: "Azul",
    labelEn: "Blue",
    color: "#38BDF8",
    accent: "#7DD3FC",
    barCls: "bg-gradient-to-r from-sky-500 to-sky-300",
    textCls: "text-sky-300",
  },
  {
    key: "purple",
    labelEs: "Morado",
    labelEn: "Purple",
    color: "#C084FC",
    accent: "#E9D5FF",
    barCls: "bg-gradient-to-r from-purple-500 to-fuchsia-300",
    textCls: "text-purple-300",
  },
  {
    key: "gold",
    labelEs: "Dorado",
    labelEn: "Gold",
    color: "#F5B841",
    accent: "#FDE68A",
    barCls: "bg-gradient-to-r from-amber-500 to-yellow-300",
    textCls: "text-amber-300",
  },
];

const ARTIFACT_RELIC_ITEMS = [
  { key: "runes" as const, itemId: "T4_RUNE", tint: "text-sky-300" },
  { key: "souls" as const, itemId: "T4_SOUL", tint: "text-purple-300" },
  { key: "relics" as const, itemId: "T4_RELIC", tint: "text-amber-300" },
];

export function HomeView({
  language,
  config,
  activeServer,
  playerSnapshot,
  syncingPlayer,
  onSyncPlayer,
  onOpenSettings,
  onNotify,
}: HomeViewProps) {
  const t = TEXT[language];

  const displayName = playerSnapshot?.name ?? config.player_name ?? "";
  const playerServer = activeServer;

  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nickInput, setNickInput] = useState(displayName);
  const [switchError, setSwitchError] = useState<string | null>(null);

  // Automatic live session state (clean waiting state until Albion match data arrives)
  const [session, setSession] = useState<LiveSessionState>(() =>
    loadLiveSession(),
  );
  const [listenerStatus, setListenerStatus] =
    useState<ListenerStatusPayload | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});

  useEffect(() => {
    saveLiveSession(session);
  }, [session]);

  useEffect(() => {
    let active = true;
    api
      .getLiveSessionState()
      .then((snap) => {
        if (active && snap) setSession(normalizeLiveSession(snap));
      })
      .catch(() => {
        /* ignore outside desktop runtime */
      });
    api
      .getListenerStatus()
      .then((st) => {
        if (active) setListenerStatus(st);
      })
      .catch(() => {
        /* ignore outside desktop runtime */
      });

    let unlistenSession = () => {};
    let unlistenStatus = () => {};
    void subscribeLiveSessionUpdates((next) => {
      if (active) setSession(next);
    }).then((fn) => {
      unlistenSession = fn;
    });
    void subscribeListenerStatus((next) => {
      if (active) setListenerStatus(next);
    }).then((fn) => {
      unlistenStatus = fn;
    });

    return () => {
      active = false;
      unlistenSession();
      unlistenStatus();
    };
  }, []);

  useEffect(() => {
    if (session.status !== "active" || !session.startedAt) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [session.status, session.startedAt]);

  useEffect(() => {
    setNickInput(displayName);
    setSwitchError(null);
    setEditingIdentity(false);
  }, [displayName, activeServer]);

  const topWeapons = useMemo(
    () => computeTopWeapons(playerSnapshot?.combats ?? [], 5),
    [playerSnapshot],
  );

  useEffect(() => {
    if (topWeapons.length === 0) return;
    let active = true;
    const unresolved = topWeapons.filter(
      (w) => !resolvedWeaponNames[w.baseItemId],
    );
    if (unresolved.length === 0) return;

    Promise.all(
      unresolved.map(async (w) => {
        try {
          const matches = await api.searchMarketCatalog(w.baseItemId, null, 3);
          const hit =
            matches.find(
              (m) => m.item_id.toUpperCase() === w.baseItemId.toUpperCase(),
            ) ?? matches[0];
          if (hit) {
            return [
              w.baseItemId,
              {
                es: shortenWeaponName(hit.name_es, "es"),
                en: shortenWeaponName(hit.name_en, "en"),
              },
            ] as const;
          }
        } catch {
          /* ignore outside Tauri */
        }
        return null;
      }),
    ).then((pairs) => {
      if (!active) return;
      const updates: Record<string, { es: string; en: string }> = {};
      for (const pair of pairs) {
        if (pair) updates[pair[0]] = pair[1];
      }
      if (Object.keys(updates).length > 0) {
        setResolvedWeaponNames((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      active = false;
    };
  }, [topWeapons, resolvedWeaponNames]);

  async function handleSubmitIdentity(e: React.FormEvent) {
    e.preventDefault();
    const clean = nickInput.trim();
    if (!clean) return;
    setSwitchError(null);

    const sameIdentity =
      playerSnapshot &&
      playerSnapshot.server === activeServer &&
      playerSnapshot.name.toLowerCase() === clean.toLowerCase();

    const res = await onSyncPlayer(
      activeServer,
      clean,
      sameIdentity ? playerSnapshot.player_id : null,
      { silentErrorToast: true },
    );

    if (res.ok) {
      setEditingIdentity(false);
      setSwitchError(null);
    } else {
      setSwitchError(
        res.error ||
          (language === "es"
            ? `No encontramos ese personaje en ${serverLabel(activeServer, language)}.`
            : `We couldn't find that character in ${serverLabel(activeServer, language)}.`),
      );
    }
  }

  async function handleQuickRefresh() {
    if (playerSnapshot) {
      await onSyncPlayer(
        playerSnapshot.server,
        playerSnapshot.name,
        playerSnapshot.player_id,
      );
      return;
    }
    if (displayName) {
      await onSyncPlayer(activeServer, displayName, config.player_id ?? null);
    }
  }

  async function handleResetSession() {
    try {
      const snap = await api.resetLiveSession();
      setSession(normalizeLiveSession(snap.session));
      setListenerStatus(snap.listener_status);
    } catch {
      setSession(createIdleLiveSession());
    }
    onNotify(language === "es" ? "Sesión reiniciada." : "Session reset.");
  }

  // Verified Albion profile metrics (100% real data from Albion profile)
  const killFame = playerSnapshot?.kill_fame ?? 0;
  const deathFame = playerSnapshot?.death_fame ?? 0;
  const pveFame = playerSnapshot?.pve_fame ?? 0;
  const fameRatio = playerSnapshot?.fame_ratio ?? 0;
  const totalPvpFamePool = killFame + deathFame;
  const killFameSharePct =
    totalPvpFamePool > 0
      ? Math.round((killFame / totalPvpFamePool) * 100)
      : 0;
  const deathFameSharePct = totalPvpFamePool > 0 ? 100 - killFameSharePct : 0;

  const guildName = playerSnapshot?.guild_name ?? null;
  const allianceName = playerSnapshot?.alliance_name ?? null;
  const guildFullDisplay = guildName
    ? allianceName
      ? `[${allianceName}] ${guildName}`
      : guildName
    : t.homeNoGuild;

  // Live session computed metrics
  const isSessionActive =
    session.status === "active" || listenerStatus?.state === "connected";
  const needsPermission =
    listenerStatus?.state === "permission_required" ||
    listenerStatus?.state === "error";
  const isListenerDisabled = listenerStatus?.state === "disabled";
  const effectiveElapsedMs =
    isSessionActive && session.startedAt
      ? Math.max(session.elapsedMs, nowMs - session.startedAt)
      : session.elapsedMs;
  const silverPerHour = computeSilverPerHour(
    session.estimatedSilver,
    effectiveElapsedMs,
  );
  const totalChests =
    session.chests.green +
    session.chests.blue +
    session.chests.purple +
    session.chests.gold;
  const sessionHasData = hasLiveSessionActivity(session);

  const maxWeaponUses = topWeapons[0]?.uses ?? 1;

  const avatarUrl = resolvePlayerAvatar(config, displayName);
  const mainWeaponId =
    playerSnapshot?.latest_equipment.MainHand?.Type ??
    config.player_main_weapon ??
    null;
  const mainWeaponQuality =
    playerSnapshot?.latest_equipment.MainHand?.Quality ?? 1;

  return (
    <div className="space-y-6">
      {/* HERO: Protagonist Player Profile + Unified Hairline Metrics Band */}
      <Panel className="wl-stagger-1 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 65% 80% at 8% 12%, rgba(226, 184, 102, 0.1), transparent 60%)",
          }}
        />

        {/* Top Hero Row */}
        <div className="relative flex flex-wrap items-start justify-between gap-5 p-6 sm:p-7">
          <div className="flex min-w-0 items-center gap-5">
            <div className="relative h-[82px] w-[82px] shrink-0 overflow-hidden rounded-2xl border border-white/[0.14] border-t-white/[0.22] bg-[#0B0B0E]/85 shadow-[0_12px_36px_rgba(0,0,0,0.5)] sm:h-[92px] sm:w-[92px]">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={displayName}
                  className="h-full w-full object-cover"
                />
              ) : mainWeaponId ? (
                <AlbionItemIcon
                  itemId={mainWeaponId}
                  quality={mainWeaponQuality}
                  size={92}
                  alt={displayName}
                  className="!h-full !w-full !rounded-none !border-0 !bg-transparent"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center text-[26px] font-bold tracking-tight text-[#FAFAFA]">
                  {playerInitials(displayName)}
                </span>
              )}
            </div>

            <div className="min-w-0 space-y-2">
              <h2 className="truncate py-1 text-[30px] font-bold leading-snug tracking-tight text-[#FAFAFA] sm:text-[36px]">
                {displayName}
              </h2>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex max-w-full items-center gap-2 rounded-lg border px-3 py-1 text-[13.5px] font-semibold ${
                    guildName
                      ? "border-[#E2B866]/28 bg-[#E2B866]/[0.09] text-[#FAFAFA]"
                      : "border-white/[0.08] bg-white/[0.04] text-[#98989F]"
                  }`}
                >
                  <Shield
                    className={`h-3.5 w-3.5 shrink-0 ${
                      guildName ? "text-[#E2B866]" : "text-[#71717A]"
                    }`}
                  />
                  <span className="truncate">{guildFullDisplay}</span>
                </span>

                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[12px] font-medium text-[#D4D4D8]">
                  <Globe className="h-3.5 w-3.5 text-[#98989F]" />
                  <span>{serverLabel(playerServer, language)}</span>
                </span>
              </div>
            </div>
          </div>

          {/* Switch Character (current Sidebar region only — no duplicate region dropdown) */}
          {editingIdentity ? (
            <div className="w-full space-y-2 sm:w-auto">
              <form
                onSubmit={(e) => void handleSubmitIdentity(e)}
                className="flex flex-wrap items-center gap-2"
              >
                <input
                  value={nickInput}
                  onChange={(e) => {
                    setNickInput(e.target.value);
                    if (switchError) setSwitchError(null);
                  }}
                  placeholder={t.homeNickPlaceholder}
                  autoFocus
                  spellCheck={false}
                  className="wl-input w-52 rounded-xl px-3.5 py-2 text-[13.5px]"
                />
                <button
                  type="submit"
                  disabled={syncingPlayer || !nickInput.trim()}
                  className="wl-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px]"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
                  />
                  <span>{t.homeStartBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingIdentity(false);
                    setSwitchError(null);
                    setNickInput(displayName);
                  }}
                  className="wl-btn-secondary rounded-xl p-2 text-[#98989F] hover:text-[#FAFAFA]"
                  aria-label={language === "es" ? "Cancelar" : "Cancel"}
                >
                  <X className="h-4 w-4" />
                </button>
              </form>

              {switchError && (
                <div className="flex items-center gap-1.5 text-[12px] text-[#FCA5A5]">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#F87171]" />
                  <span>{switchError}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setNickInput(displayName);
                  setSwitchError(null);
                  setEditingIdentity(true);
                }}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px]"
              >
                <Pencil className="h-3.5 w-3.5 text-[#98989F]" />
                <span>{t.homeChangePlayer}</span>
              </button>
              <button
                type="button"
                disabled={syncingPlayer}
                onClick={() => void handleQuickRefresh()}
                className="wl-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
                />
                <span>{t.homeSyncBtn}</span>
              </button>
            </div>
          )}
        </div>

        {/* Unified Frosted Hairline Metrics Strip (no nested boxes, no corner icon squares) */}
        <div className="relative grid grid-cols-1 divide-y divide-white/[0.06] border-t border-white/[0.06] sm:grid-cols-2 sm:divide-y-0 sm:divide-x lg:grid-cols-4">
          <div className="px-6 py-4.5">
            <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
              {t.homePvpFame}
            </div>
            <div
              title={formatSilver(killFame, language)}
              className="tabular-nums mt-1.5 text-[28px] font-semibold leading-snug tracking-tight text-[#FAFAFA]"
            >
              {formatCompactFame(killFame)}
            </div>
            <div className="tabular-nums mt-0.5 truncate text-[12px] text-[#8E8E93]">
              {formatSilver(killFame, language)}
            </div>
          </div>

          <div className="px-6 py-4.5">
            <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
              {t.homePveFame}
            </div>
            <div
              title={formatSilver(pveFame, language)}
              className="tabular-nums mt-1.5 text-[28px] font-semibold leading-snug tracking-tight text-[#E2B866]"
            >
              {formatCompactFame(pveFame)}
            </div>
            <div className="tabular-nums mt-0.5 truncate text-[12px] text-[#8E8E93]">
              {formatSilver(pveFame, language)}
            </div>
          </div>

          <div className="px-6 py-4.5">
            <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
              {t.homeFameRatio}
            </div>
            <div
              className={`tabular-nums mt-1.5 text-[28px] font-semibold leading-snug tracking-tight ${
                fameRatio >= 1
                  ? "text-[#34D399]"
                  : fameRatio > 0
                    ? "text-[#F87171]"
                    : "text-[#FAFAFA]"
              }`}
            >
              {fameRatio.toFixed(2)}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-[#8E8E93]">
              <span className="truncate">
                {language === "es" ? "Fama muerte" : "Death fame"}
              </span>
              <span
                title={formatSilver(deathFame, language)}
                className="tabular-nums shrink-0 font-medium text-[#D4D4D8]"
              >
                {formatCompactFame(deathFame)}
              </span>
            </div>
            <div className="mt-2 flex h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
              {totalPvpFamePool > 0 && (
                <>
                  <div
                    className="wl-animate-bar wl-bar-smooth h-full bg-emerald-400"
                    style={{ width: `${killFameSharePct}%` }}
                  />
                  <div
                    className="wl-animate-bar wl-bar-smooth h-full bg-rose-400"
                    style={{ width: `${deathFameSharePct}%` }}
                  />
                </>
              )}
            </div>
          </div>

          <div className="px-6 py-4.5">
            <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
              {t.homeGuildAlliance}
            </div>
            <div className="mt-1.5 truncate py-0.5 text-[21px] font-semibold leading-snug tracking-tight text-[#FAFAFA]">
              {guildName ?? t.homeNoGuild}
            </div>
            <div className="mt-0.5 truncate text-[12px] text-[#8E8E93]">
              {allianceName
                ? `${language === "es" ? "Alianza" : "Alliance"} [${allianceName}]`
                : serverLabel(playerServer, language)}
            </div>
          </div>
        </div>
      </Panel>

      {/* LIVE SESSION BLOCK: Unified Frosted Glass Surface with Hairline Dividers */}
      <Panel className="wl-stagger-2 overflow-hidden">
        {/* Live Session Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-[16px] font-semibold tracking-tight text-[#FAFAFA]">
              {t.homeLiveSessionTitle}
            </h3>

            {needsPermission && onOpenSettings ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-2 rounded-full border border-[#F87171]/35 bg-[#F87171]/12 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#FCA5A5] transition-colors hover:bg-[#F87171]/20"
              >
                <span className="h-2 w-2 rounded-full bg-[#F87171]" />
                <span>{t.homePermNeeded}</span>
              </button>
            ) : (
              <span
                className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${
                  isSessionActive
                    ? "border-emerald-400/30 bg-emerald-400/12 text-[#34D399]"
                    : needsPermission
                      ? "border-[#F87171]/35 bg-[#F87171]/12 text-[#FCA5A5]"
                      : "border-white/[0.09] bg-white/[0.04] text-[#A1A1AA]"
                }`}
              >
                <span className="relative flex h-2 w-2">
                  {!isListenerDisabled && !needsPermission && (
                    <span
                      className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-65 ${
                        isSessionActive ? "bg-emerald-400" : "bg-[#E2B866]"
                      }`}
                    />
                  )}
                  <span
                    className={`relative inline-flex h-2 w-2 rounded-full ${
                      isSessionActive
                        ? "bg-emerald-400"
                        : needsPermission
                          ? "bg-[#F87171]"
                          : isListenerDisabled
                            ? "bg-[#71717A]"
                            : "bg-[#E2B866]"
                    }`}
                  />
                </span>
                <span>
                  {isSessionActive
                    ? t.homeInMatch
                    : needsPermission
                      ? t.homePermNeeded
                      : isListenerDisabled
                        ? t.homeDetectionPaused
                        : t.homeWaitingAlbion}
                </span>
              </span>
            )}

            {session.zoneName && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 text-[12px] font-medium text-[#D4D4D8]">
                <MapPin className="h-3 w-3 text-[#E2B866]" />
                <span className="max-w-[200px] truncate">{session.zoneName}</span>
              </span>
            )}
          </div>

          {sessionHasData && (
            <button
              type="button"
              onClick={() => void handleResetSession()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px]"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#98989F]" />
              <span>{t.homeResetSession}</span>
            </button>
          )}
        </div>

        {/* Band 1: Mazmorras + Tiempo + Plata estimada */}
        <div className="grid grid-cols-1 divide-y divide-white/[0.06] border-t border-white/[0.06] md:grid-cols-3 md:divide-y-0 md:divide-x">
          <div className="px-6 py-4.5">
            <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
              {t.homeDungeonsCompleted}
            </div>
            <div className="tabular-nums mt-1.5 text-[30px] font-semibold leading-snug tracking-tight text-[#FAFAFA]">
              {session.dungeonsCompleted}
            </div>
          </div>

          <div className="px-6 py-4.5">
            <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
              {t.homeSessionTime}
            </div>
            <div className="tabular-nums mt-1.5 text-[30px] font-semibold leading-snug tracking-tight text-[#FAFAFA]">
              {formatDurationHms(effectiveElapsedMs)}
            </div>
          </div>

          <div className="px-6 py-4.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
                {t.homeSessionSilver}
              </span>
              <span className="tabular-nums text-[11.5px] font-semibold text-[#E2B866]/90">
                {silverPerHour > 0
                  ? `${formatCompactSilver(silverPerHour)}/h`
                  : "0/h"}
              </span>
            </div>
            <div
              title={formatSilver(session.estimatedSilver, language)}
              className="tabular-nums mt-1.5 text-[30px] font-semibold leading-snug tracking-tight text-[#E2B866]"
            >
              {session.estimatedSilver >= 1_000_000
                ? formatCompactSilver(session.estimatedSilver)
                : formatSilver(session.estimatedSilver, language)}
            </div>
          </div>
        </div>

        {/* Band 2: Cofres abiertos */}
        <div className="border-t border-white/[0.06] px-6 py-4.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ChestIcon color="#F5B841" accent="#FDE68A" size={22} />
              <h4 className="text-[13.5px] font-semibold text-[#FAFAFA]">
                {t.homeChestsTitle}
              </h4>
              <span className="tabular-nums text-[12px] font-semibold text-[#98989F]">
                {totalChests}
              </span>
            </div>

            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07] sm:w-52">
              {totalChests > 0 &&
                CHEST_RARITIES.map((rarity) => {
                  const count = session.chests[rarity.key];
                  if (count === 0) return null;
                  const pct = (count / totalChests) * 100;
                  return (
                    <div
                      key={rarity.key}
                      className={`wl-animate-bar wl-bar-smooth h-full ${rarity.barCls}`}
                      style={{ width: `${pct}%` }}
                    />
                  );
                })}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 divide-y divide-white/[0.06] sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            {CHEST_RARITIES.map((rarity, idx) => {
              const count = session.chests[rarity.key];
              const sharePct =
                totalChests > 0 ? Math.round((count / totalChests) * 100) : 0;
              const label = language === "es" ? rarity.labelEs : rarity.labelEn;

              return (
                <div
                  key={rarity.key}
                  className={`py-2.5 ${idx === 0 ? "lg:pr-5" : idx === 3 ? "lg:pl-5" : "lg:px-5"}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <ChestIcon
                        color={rarity.color}
                        accent={rarity.accent}
                        size={28}
                      />
                      <span
                        className={`text-[12.5px] font-semibold ${rarity.textCls}`}
                      >
                        {label}
                      </span>
                    </div>
                    <div className="tabular-nums flex items-baseline gap-2">
                      <span className="text-[22px] font-semibold leading-none text-[#FAFAFA]">
                        {count}
                      </span>
                      <span className="text-[11px] text-[#8E8E93]">
                        {sharePct}%
                      </span>
                    </div>
                  </div>
                  <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                    <div
                      className={`wl-animate-bar wl-bar-smooth h-full rounded-full ${rarity.barCls}`}
                      style={{ width: `${sharePct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Band 3: Bolsas de botín (hairline divided, real Albion icons for Runes/Souls/Relics) */}
        <div className="border-t border-white/[0.06] px-6 py-4.5">
          <h4 className="mb-3 text-[13.5px] font-semibold text-[#FAFAFA]">
            {t.homeLootBagsTitle}
          </h4>

          <div className="grid grid-cols-2 divide-y divide-white/[0.06] sm:grid-cols-5 sm:divide-y-0 sm:divide-x">
            <div className="py-2 sm:pr-4">
              <div className="text-[11.5px] font-medium text-[#98989F]">
                {t.homeBagsOpened}
              </div>
              <div className="tabular-nums mt-1 text-[22px] font-semibold leading-snug text-[#FAFAFA]">
                {session.lootBags.bagsOpened}
              </div>
            </div>

            <div className="py-2 sm:px-4">
              <div className="text-[11.5px] font-medium text-[#98989F]">
                {t.homeBagItems}
              </div>
              <div className="tabular-nums mt-1 text-[22px] font-semibold leading-snug text-[#FAFAFA]">
                {session.lootBags.itemsCount}
              </div>
            </div>

            {ARTIFACT_RELIC_ITEMS.map((entry) => {
              const label =
                entry.key === "runes"
                  ? t.homeRunes
                  : entry.key === "souls"
                    ? t.homeSouls
                    : t.homeRelics;
              const value = session.lootBags[entry.key];

              return (
                <div
                  key={entry.key}
                  className="flex items-center gap-3 py-2 sm:px-4"
                >
                  <AlbionItemIcon
                    itemId={entry.itemId}
                    size={36}
                    alt={label}
                    className="!rounded-lg !border-white/[0.08] !bg-white/[0.04]"
                  />
                  <div className="min-w-0">
                    <div
                      className={`truncate text-[11.5px] font-semibold ${entry.tint}`}
                    >
                      {label}
                    </div>
                    <div className="tabular-nums mt-0.5 text-[21px] font-semibold leading-none text-[#FAFAFA]">
                      {value}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Band 4: Recogido recientemente (immediate live pickups) */}
        {session.recentPickups.length > 0 && (
          <div className="border-t border-white/[0.06] px-6 py-4.5">
            <div className="flex items-center gap-2.5">
              <h4 className="text-[13.5px] font-semibold text-[#FAFAFA]">
                {t.homeRecentPickupsTitle}
              </h4>
              <span className="tabular-nums text-[12px] font-semibold text-[#98989F]">
                {session.recentPickups.length}
              </span>
            </div>

            <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
              {session.recentPickups.map((item) => {
                const itemName =
                  language === "es" ? item.nameEs : item.nameEn;
                const sourceLabel =
                  item.source === "chest"
                    ? t.homeSourceChest
                    : item.source === "bag"
                      ? t.homeSourceBag
                      : t.homeSourcePickup;

                return (
                  <div
                    key={item.id}
                    className="flex w-[195px] shrink-0 items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5 transition-colors hover:border-white/[0.16]"
                  >
                    <div className="relative shrink-0">
                      <AlbionItemIcon
                        itemId={item.itemId}
                        quality={item.quality}
                        size={38}
                        alt={itemName}
                      />
                      <span className="tabular-nums absolute -right-1.5 -bottom-1.5 rounded-md border border-white/[0.15] bg-[#111113] px-1.5 py-0.5 text-[10px] font-bold leading-none text-[#FAFAFA]">
                        ×{item.quantity}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        title={itemName}
                        className="truncate text-[12.5px] font-semibold text-[#FAFAFA]"
                      >
                        {itemName}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#8E8E93]">
                          {sourceLabel}
                        </span>
                        {item.estimatedSilver > 0 && (
                          <span className="tabular-nums text-[12px] font-semibold text-[#E2B866]">
                            {formatCompactSilver(item.estimatedSilver)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Band 5: Botín destacado */}
        <div className="border-t border-white/[0.06] px-6 py-4.5">
          <div className="flex items-center gap-2.5">
            <h4 className="text-[13.5px] font-semibold text-[#FAFAFA]">
              {t.homeHighlightedLootTitle}
            </h4>
            {session.highlightedLoot.length > 0 && (
              <span className="tabular-nums text-[12px] font-semibold text-[#98989F]">
                {session.highlightedLoot.length}
              </span>
            )}
          </div>

          {session.highlightedLoot.length === 0 ? (
            <p className="mt-2 text-[13px] text-[#8E8E93]">
              {t.homeHighlightedLootEmpty}
            </p>
          ) : (
            <div className="mt-3 flex gap-4 overflow-x-auto pb-1">
              {session.highlightedLoot.map((item) => {
                const itemName =
                  language === "es" ? item.nameEs : item.nameEn;
                const sourceLabel =
                  item.source === "chest"
                    ? t.homeSourceChest
                    : item.source === "bag"
                      ? t.homeSourceBag
                      : t.homeSourcePickup;

                return (
                  <div
                    key={item.id}
                    className="flex w-[210px] shrink-0 items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5 transition-colors hover:border-[#E2B866]/30"
                  >
                    <div className="relative shrink-0">
                      <AlbionItemIcon
                        itemId={item.itemId}
                        quality={item.quality}
                        size={44}
                        alt={itemName}
                      />
                      {item.quantity > 1 && (
                        <span className="tabular-nums absolute -right-1.5 -bottom-1.5 rounded-md border border-white/[0.15] bg-[#111113] px-1.5 py-0.5 text-[10.5px] font-bold leading-none text-[#FAFAFA]">
                          x{item.quantity}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        title={itemName}
                        className="truncate text-[13px] font-semibold text-[#FAFAFA]"
                      >
                        {itemName}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="tabular-nums text-[13px] font-bold text-[#E2B866]">
                          {formatCompactSilver(item.estimatedSilver)}
                        </span>
                        <span className="text-[11px] font-medium text-[#8E8E93]">
                          {sourceLabel}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>

      {/* MOST USED WEAPONS (Hairline-divided rows led by real Albion icons) */}
      <Panel className="wl-stagger-3 overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <h3 className="text-[16px] font-semibold tracking-tight text-[#FAFAFA]">
              {t.homeTopWeaponsTitle}
            </h3>
            {topWeapons.length > 0 && (
              <span className="tabular-nums text-[12px] font-medium text-[#8E8E93]">
                Top {topWeapons.length}
              </span>
            )}
          </div>
        </div>

        {topWeapons.length === 0 ? (
          <div className="flex items-center justify-between gap-3 px-6 py-5">
            <span className="text-[13.5px] text-[#8E8E93]">
              {language === "es"
                ? "Sin combates recientes"
                : "No recent combats"}
            </span>
            <button
              type="button"
              disabled={syncingPlayer}
              onClick={() => void handleQuickRefresh()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
              <span>{t.homeSyncBtn}</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {topWeapons.map((weapon, idx) => {
              const resolved = resolvedWeaponNames[weapon.baseItemId];
              const shortName = resolved
                ? resolved[language]
                : fallbackShortWeaponName(weapon.familyKey, language);
              const usagePct = Math.max(
                14,
                Math.round((weapon.uses / maxWeaponUses) * 100),
              );
              const winPositive = weapon.winRate >= 50;

              return (
                <div
                  key={weapon.familyKey}
                  className="group flex items-center gap-4 px-6 py-3.5 transition-colors hover:bg-white/[0.025]"
                >
                  <span
                    className={`tabular-nums w-5 shrink-0 text-center text-[12.5px] font-semibold ${
                      idx === 0 ? "text-[#E2B866]" : "text-[#71717A]"
                    }`}
                  >
                    {idx + 1}
                  </span>

                  <div className="shrink-0 transition-transform duration-150 group-hover:scale-105">
                    <AlbionItemIcon
                      itemId={weapon.sampleItemId}
                      quality={weapon.quality}
                      size={44}
                      alt={shortName}
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate text-[14.5px] font-semibold text-[#FAFAFA]">
                        {shortName}
                      </span>

                      <div className="tabular-nums flex items-center gap-3 text-[12.5px] font-semibold">
                        <span className="inline-flex items-center gap-1 text-[#D4D4D8]">
                          <Swords className="h-3.5 w-3.5 text-[#8E8E93]" />
                          {weapon.uses}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 ${
                            winPositive ? "text-[#34D399]" : "text-[#F87171]"
                          }`}
                        >
                          <Trophy className="h-3.5 w-3.5" />
                          {weapon.winRate}%
                        </span>
                      </div>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className="wl-animate-bar wl-bar-smooth flex h-full overflow-hidden rounded-full"
                        style={{ width: `${usagePct}%` }}
                      >
                        {weapon.winRate > 0 && (
                          <div
                            className="h-full bg-gradient-to-r from-emerald-500 to-emerald-300"
                            style={{ width: `${weapon.winRate}%` }}
                          />
                        )}
                        {weapon.winRate < 100 && (
                          <div
                            className="h-full bg-gradient-to-r from-rose-500/80 to-rose-400/80"
                            style={{ width: `${100 - weapon.winRate}%` }}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
