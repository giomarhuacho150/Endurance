import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Backpack,
  Camera,
  Coins,
  Compass,
  Flame,
  Gem,
  Globe,
  Package,
  Pencil,
  RefreshCw,
  RotateCcw,
  Scale,
  Shield,
  Swords,
  Timer,
  TrendingUp,
  Trophy,
  X,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { ChestIcon } from "../components/ChestIcon";
import { Panel } from "../components/ui";
import { playerInitials, processAvatarFile } from "../lib/avatar";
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
  saveLiveSession,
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
  onUploadAvatar: (dataUrl: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];

interface ChestMeta {
  key: ChestRarity;
  labelEs: string;
  labelEn: string;
  color: string;
  accent: string;
  borderCls: string;
  glowBg: string;
  barCls: string;
  textCls: string;
  badgeCls: string;
}

const CHEST_RARITIES: ChestMeta[] = [
  {
    key: "green",
    labelEs: "Verde",
    labelEn: "Green",
    color: "#34D399",
    accent: "#6EE7B7",
    borderCls: "border-emerald-400/22",
    glowBg:
      "radial-gradient(circle at 22% 18%, rgba(52, 211, 153, 0.14), transparent 65%)",
    barCls: "bg-gradient-to-r from-emerald-500 to-emerald-300",
    textCls: "text-emerald-300",
    badgeCls: "bg-emerald-400/12 text-emerald-300 border-emerald-400/25",
  },
  {
    key: "blue",
    labelEs: "Azul",
    labelEn: "Blue",
    color: "#38BDF8",
    accent: "#7DD3FC",
    borderCls: "border-sky-400/22",
    glowBg:
      "radial-gradient(circle at 22% 18%, rgba(56, 189, 248, 0.14), transparent 65%)",
    barCls: "bg-gradient-to-r from-sky-500 to-sky-300",
    textCls: "text-sky-300",
    badgeCls: "bg-sky-400/12 text-sky-300 border-sky-400/25",
  },
  {
    key: "purple",
    labelEs: "Morado",
    labelEn: "Purple",
    color: "#C084FC",
    accent: "#E9D5FF",
    borderCls: "border-purple-400/22",
    glowBg:
      "radial-gradient(circle at 22% 18%, rgba(192, 132, 252, 0.15), transparent 65%)",
    barCls: "bg-gradient-to-r from-purple-500 to-fuchsia-300",
    textCls: "text-purple-300",
    badgeCls: "bg-purple-400/12 text-purple-300 border-purple-400/25",
  },
  {
    key: "gold",
    labelEs: "Dorado",
    labelEn: "Gold",
    color: "#F5B841",
    accent: "#FDE68A",
    borderCls: "border-amber-400/25",
    glowBg:
      "radial-gradient(circle at 22% 18%, rgba(245, 184, 65, 0.16), transparent 65%)",
    barCls: "bg-gradient-to-r from-amber-500 to-yellow-300",
    textCls: "text-amber-300",
    badgeCls: "bg-amber-400/12 text-amber-300 border-amber-400/28",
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
  onUploadAvatar,
  onNotify,
}: HomeViewProps) {
  const t = TEXT[language];
  const fileInputRef = useRef<HTMLInputElement>(null);

  const displayName = playerSnapshot?.name ?? config.player_name ?? "";
  const playerServer = playerSnapshot?.server ?? activeServer;

  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nickInput, setNickInput] = useState(displayName);
  const [serverInput, setServerInput] = useState<AlbionServer>(playerServer);
  const [switchError, setSwitchError] = useState<string | null>(null);

  // Automatic live session state (clean waiting state until Albion match data arrives)
  const [session, setSession] = useState<LiveSessionState>(() =>
    loadLiveSession(),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});

  useEffect(() => {
    saveLiveSession(session);
  }, [session]);

  useEffect(() => {
    let cleanup = () => {};
    void subscribeLiveSessionUpdates((next) => {
      setSession(next);
    }).then((unlisten) => {
      cleanup = unlisten;
    });
    return () => cleanup();
  }, []);

  useEffect(() => {
    if (session.status !== "active" || !session.startedAt) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [session.status, session.startedAt]);

  useEffect(() => {
    if (playerSnapshot) {
      setNickInput(playerSnapshot.name);
      setServerInput(playerSnapshot.server);
    }
  }, [playerSnapshot]);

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
      playerSnapshot.server === serverInput &&
      playerSnapshot.name.toLowerCase() === clean.toLowerCase();

    const res = await onSyncPlayer(
      serverInput,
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
            ? "No encontramos ese personaje en la región elegida."
            : "We couldn't find that character in the selected region."),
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

  async function handleAvatarChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await processAvatarFile(file);
      await onUploadAvatar(dataUrl);
      onNotify(language === "es" ? "Foto actualizada." : "Photo updated.");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  }

  function handleResetSession() {
    setSession(createIdleLiveSession());
    onNotify(language === "es" ? "Sesión limpiada." : "Session cleared.");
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
  const isSessionActive = session.status === "active";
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

  const avatarUrl = config.player_avatar ?? null;
  const mainWeaponId =
    playerSnapshot?.latest_equipment.MainHand?.Type ??
    config.player_main_weapon ??
    null;
  const mainWeaponQuality =
    playerSnapshot?.latest_equipment.MainHand?.Quality ?? 1;

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => void handleAvatarChange(e)}
      />

      {/* HERO: Protagonist Player Profile + 100% Verified Albion Stats */}
      <Panel className="wl-stagger-1 relative overflow-hidden border-white/[0.11] p-6 sm:p-7">
        {/* Ambient protagonist glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 65% 80% at 10% 15%, rgba(226, 184, 102, 0.12), transparent 62%), radial-gradient(ellipse 50% 60% at 92% 10%, rgba(255, 255, 255, 0.04), transparent 60%)",
          }}
        />

        <div className="relative space-y-6">
          {/* Top Hero Row: Big Avatar + Prominent Player Name + Guild/Alliance + Actions */}
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="flex min-w-0 items-center gap-5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={language === "es" ? "Cambiar foto" : "Change photo"}
                className="group relative h-[84px] w-[84px] shrink-0 overflow-hidden rounded-2xl border border-white/[0.16] bg-[#0B0B0E]/90 shadow-[0_12px_36px_rgba(0,0,0,0.55)] ring-1 ring-[#E2B866]/20 transition-all duration-200 hover:scale-[1.03] hover:border-[#E2B866]/50 sm:h-[96px] sm:w-[96px]"
              >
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
                    size={96}
                    alt={displayName}
                    className="!h-full !w-full !rounded-none !border-0 !bg-transparent"
                  />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-[28px] font-bold tracking-tight text-[#FAFAFA]">
                    {playerInitials(displayName)}
                  </span>
                )}
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/68 opacity-0 transition-opacity group-hover:opacity-100">
                  <Camera className="h-5 w-5 text-[#FAFAFA]" />
                  <span className="text-[10.5px] font-semibold text-[#FAFAFA]">
                    {language === "es" ? "Foto" : "Photo"}
                  </span>
                </span>
              </button>

              <div className="min-w-0 space-y-2.5">
                <h2 className="truncate text-[30px] font-extrabold leading-none tracking-tight text-[#FAFAFA] sm:text-[38px]">
                  {displayName}
                </h2>

                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`inline-flex max-w-full items-center gap-2 rounded-xl border px-3.5 py-1.5 text-[14.5px] font-semibold sm:text-[15.5px] ${
                      guildName
                        ? "border-[#E2B866]/30 bg-[#E2B866]/[0.1] text-[#FAFAFA]"
                        : "border-white/[0.09] bg-white/[0.04] text-[#98989F]"
                    }`}
                  >
                    <Shield
                      className={`h-4 w-4 shrink-0 ${
                        guildName ? "text-[#E2B866]" : "text-[#71717A]"
                      }`}
                    />
                    <span className="truncate">{guildFullDisplay}</span>
                  </span>

                  <span className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#08080A]/75 px-3 py-1.5 text-[12.5px] font-medium text-[#D4D4D8]">
                    <Globe className="h-3.5 w-3.5 text-[#98989F]" />
                    <span>{serverLabel(playerServer, language)}</span>
                  </span>
                </div>
              </div>
            </div>

            {/* Switch Character / Refresh Actions */}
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
                    className="wl-input w-48 rounded-xl px-3.5 py-2 text-[13.5px]"
                  />
                  <select
                    value={serverInput}
                    onChange={(e) => {
                      setServerInput(e.target.value as AlbionServer);
                      if (switchError) setSwitchError(null);
                    }}
                    className="wl-input rounded-xl px-3 py-2 text-[13.5px]"
                  >
                    {SERVERS.map((srv) => (
                      <option key={srv} value={srv}>
                        {serverLabel(srv, language)}
                      </option>
                    ))}
                  </select>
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
                      setServerInput(playerServer);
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
                    setServerInput(playerServer);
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

          {/* 100% Verified Albion Profile Metrics (NO fake 10/10 counter) */}
          <div className="grid grid-cols-1 gap-3.5 border-t border-white/[0.08] pt-5 sm:grid-cols-2 lg:grid-cols-4">
            {/* 1. Fama PvP total */}
            <div className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/65 p-4 transition-colors hover:border-emerald-400/25">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#98989F]">
                  {t.homePvpFame}
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-400/10 text-[#34D399]">
                  <Swords className="h-4 w-4" />
                </div>
              </div>
              <div
                title={formatSilver(killFame, language)}
                className="tabular-nums mt-2.5 text-[27px] font-bold leading-none tracking-tight text-[#FAFAFA]"
              >
                {formatCompactFame(killFame)}
              </div>
              <div className="tabular-nums mt-1.5 truncate text-[12px] text-[#98989F]">
                {formatSilver(killFame, language)}
              </div>
            </div>

            {/* 2. Fama PvE total */}
            <div className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/65 p-4 transition-colors hover:border-amber-400/25">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#98989F]">
                  {t.homePveFame}
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-400/20 bg-amber-400/10 text-[#E2B866]">
                  <Flame className="h-4 w-4" />
                </div>
              </div>
              <div
                title={formatSilver(pveFame, language)}
                className="tabular-nums mt-2.5 text-[27px] font-bold leading-none tracking-tight text-[#E2B866]"
              >
                {formatCompactFame(pveFame)}
              </div>
              <div className="tabular-nums mt-1.5 truncate text-[12px] text-[#98989F]">
                {formatSilver(pveFame, language)}
              </div>
            </div>

            {/* 3. Ratio de Fama real */}
            <div className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/65 p-4 transition-colors hover:border-white/[0.16]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#98989F]">
                  {t.homeFameRatio}
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.1] bg-white/[0.06] text-[#FAFAFA]">
                  <Scale className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between gap-2">
                <span
                  className={`tabular-nums text-[27px] font-bold leading-none tracking-tight ${
                    fameRatio >= 1
                      ? "text-[#34D399]"
                      : fameRatio > 0
                        ? "text-[#F87171]"
                        : "text-[#FAFAFA]"
                  }`}
                >
                  {fameRatio.toFixed(2)}
                </span>
                <span className="tabular-nums text-[11.5px] text-[#98989F]">
                  {language === "es" ? "Muerte" : "Death"}{" "}
                  {formatCompactFame(deathFame)}
                </span>
              </div>
              <div className="mt-2.5 flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                {totalPvpFamePool > 0 && (
                  <>
                    <div
                      className="wl-animate-bar wl-bar-smooth h-full bg-gradient-to-r from-emerald-500 to-emerald-300"
                      style={{ width: `${killFameSharePct}%` }}
                    />
                    <div
                      className="wl-animate-bar wl-bar-smooth h-full bg-gradient-to-r from-rose-500 to-rose-400"
                      style={{ width: `${deathFameSharePct}%` }}
                    />
                  </>
                )}
              </div>
            </div>

            {/* 4. Gremio / Alianza */}
            <div className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/65 p-4 transition-colors hover:border-[#E2B866]/25">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#98989F]">
                  {t.homeGuildAlliance}
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2B866]/20 bg-[#E2B866]/10 text-[#E2B866]">
                  <Shield className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 truncate text-[19px] font-bold leading-snug tracking-tight text-[#FAFAFA]">
                {guildName ?? t.homeNoGuild}
              </div>
              <div className="mt-1 truncate text-[12px] text-[#98989F]">
                {allianceName
                  ? `${language === "es" ? "Alianza" : "Alliance"} [${allianceName}]`
                  : serverLabel(playerServer, language)}
              </div>
            </div>
          </div>
        </div>
      </Panel>

      {/* LIVE SESSION BLOCK: Automatic tracking, ZERO manual + / - buttons */}
      <Panel className="wl-stagger-2 space-y-5 p-5 sm:p-6">
        {/* Live Session Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-[17px] font-semibold tracking-tight text-[#FAFAFA]">
              {t.homeLiveSessionTitle}
            </h3>

            <span
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[12px] font-semibold ${
                isSessionActive
                  ? "border-emerald-400/30 bg-emerald-400/12 text-[#34D399]"
                  : "border-white/[0.1] bg-[#08080A]/75 text-[#A1A1AA]"
              }`}
            >
              <span className="relative flex h-2 w-2">
                <span
                  className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-65 ${
                    isSessionActive ? "bg-emerald-400" : "bg-[#E2B866]"
                  }`}
                />
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    isSessionActive ? "bg-emerald-400" : "bg-[#E2B866]"
                  }`}
                />
              </span>
              <span>
                {isSessionActive ? t.homeInMatch : t.homeWaitingAlbion}
              </span>
            </span>
          </div>

          {sessionHasData && (
            <button
              type="button"
              onClick={handleResetSession}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px]"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#98989F]" />
              <span>{t.homeResetSession}</span>
            </button>
          )}
        </div>

        {/* 1. Mazmorras completadas + Tiempo de sesión + Plata estimada */}
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          {/* Mazmorras completadas */}
          <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/62 p-4">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-65"
              style={{
                background:
                  "radial-gradient(circle at 14% 18%, rgba(56, 189, 248, 0.11), transparent 64%)",
              }}
            />
            <div className="relative space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-sky-400/22 bg-sky-400/10 text-sky-300">
                  <Compass className="h-4 w-4" />
                </div>
                <span className="text-[13px] font-semibold text-[#D4D4D8]">
                  {t.homeDungeonsCompleted}
                </span>
              </div>
              <div className="tabular-nums text-[30px] font-bold leading-none tracking-tight text-[#FAFAFA]">
                {session.dungeonsCompleted}
              </div>
            </div>
          </div>

          {/* Tiempo de sesión */}
          <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/62 p-4">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-60"
              style={{
                background:
                  "radial-gradient(circle at 14% 18%, rgba(148, 163, 184, 0.11), transparent 64%)",
              }}
            />
            <div className="relative space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-white/[0.07] text-[#FAFAFA]">
                  <Timer className="h-4 w-4" />
                </div>
                <span className="text-[13px] font-semibold text-[#D4D4D8]">
                  {t.homeSessionTime}
                </span>
              </div>
              <div className="tabular-nums text-[30px] font-bold leading-none tracking-tight text-[#FAFAFA]">
                {formatDurationHms(effectiveElapsedMs)}
              </div>
            </div>
          </div>

          {/* Plata estimada de la sesión */}
          <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#08080A]/62 p-4">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-70"
              style={{
                background:
                  "radial-gradient(circle at 14% 18%, rgba(226, 184, 102, 0.14), transparent 64%)",
              }}
            />
            <div className="relative space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/25 bg-amber-400/12 text-[#E2B866]">
                    <Coins className="h-4 w-4" />
                  </div>
                  <span className="text-[13px] font-semibold text-[#D4D4D8]">
                    {t.homeSessionSilver}
                  </span>
                </div>
                <span className="tabular-nums inline-flex items-center gap-1 rounded-lg border border-amber-400/20 bg-amber-400/10 px-2 py-0.5 text-[11.5px] font-semibold text-[#E2B866]">
                  <TrendingUp className="h-3 w-3" />
                  {silverPerHour > 0
                    ? `${formatCompactSilver(silverPerHour)}/h`
                    : "0/h"}
                </span>
              </div>
              <div
                title={formatSilver(session.estimatedSilver, language)}
                className="tabular-nums text-[30px] font-bold leading-none tracking-tight text-[#E2B866]"
              >
                {session.estimatedSilver >= 1_000_000
                  ? formatCompactSilver(session.estimatedSilver)
                  : formatSilver(session.estimatedSilver, language)}
              </div>
            </div>
          </div>
        </div>

        {/* 2. Cofres abiertos (Verde, Azul, Morado, Dorado - Solo lectura automática) */}
        <div className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#08080A]/45 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-400/10">
                <ChestIcon color="#F5B841" accent="#FDE68A" size={20} />
              </div>
              <h4 className="text-[14.5px] font-semibold text-[#FAFAFA]">
                {t.homeChestsTitle}
              </h4>
              <span className="tabular-nums rounded-lg border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 text-[12px] font-semibold text-[#FAFAFA]">
                {totalChests}
              </span>
            </div>

            {/* Unified Distribution Bar */}
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/[0.07] sm:w-56">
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

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {CHEST_RARITIES.map((rarity) => {
              const count = session.chests[rarity.key];
              const sharePct =
                totalChests > 0 ? Math.round((count / totalChests) * 100) : 0;
              const label = language === "es" ? rarity.labelEs : rarity.labelEn;

              return (
                <div
                  key={rarity.key}
                  className={`relative overflow-hidden rounded-xl border bg-[#0B0B0E]/75 p-3.5 ${rarity.borderCls}`}
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0"
                    style={{ background: rarity.glowBg }}
                  />

                  <div className="relative space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <ChestIcon
                        color={rarity.color}
                        accent={rarity.accent}
                        size={34}
                      />
                      <span
                        className={`tabular-nums rounded-md border px-2 py-0.5 text-[11.5px] font-semibold ${rarity.badgeCls}`}
                      >
                        {sharePct}%
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`text-[12.5px] font-semibold ${rarity.textCls}`}
                      >
                        {label}
                      </span>
                      <span className="tabular-nums text-[24px] font-bold leading-none text-[#FAFAFA]">
                        {count}
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      <div
                        className={`wl-animate-bar wl-bar-smooth h-full rounded-full ${rarity.barCls}`}
                        style={{ width: `${sharePct}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3. Bolsas de botín (bolsas abiertas de mobs + ítems + runas/almas/reliquias) */}
        <div className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#08080A]/45 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.06] text-[#FAFAFA]">
                <Backpack className="h-4 w-4" />
              </div>
              <h4 className="text-[14.5px] font-semibold text-[#FAFAFA]">
                {t.homeLootBagsTitle}
              </h4>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {/* Bolsas abiertas */}
            <div className="rounded-xl border border-white/[0.07] bg-[#0B0B0E]/75 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[#98989F]">
                  {t.homeBagsOpened}
                </span>
                <Backpack className="h-3.5 w-3.5 text-[#98989F]" />
              </div>
              <div className="tabular-nums mt-2 text-[22px] font-bold leading-none text-[#FAFAFA]">
                {session.lootBags.bagsOpened}
              </div>
            </div>

            {/* Objetos */}
            <div className="rounded-xl border border-white/[0.07] bg-[#0B0B0E]/75 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[#98989F]">
                  {t.homeBagItems}
                </span>
                <Package className="h-3.5 w-3.5 text-[#98989F]" />
              </div>
              <div className="tabular-nums mt-2 text-[22px] font-bold leading-none text-[#FAFAFA]">
                {session.lootBags.itemsCount}
              </div>
            </div>

            {/* Runas, Almas, Reliquias */}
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
                  className="flex items-center gap-3 rounded-xl border border-white/[0.07] bg-[#0B0B0E]/75 p-3"
                >
                  <AlbionItemIcon
                    itemId={entry.itemId}
                    size={36}
                    alt={label}
                    className="!rounded-lg !border-white/[0.08] !bg-[#141418]"
                  />
                  <div className="min-w-0">
                    <div className={`truncate text-[12px] font-semibold ${entry.tint}`}>
                      {label}
                    </div>
                    <div className="tabular-nums mt-0.5 text-[20px] font-bold leading-none text-[#FAFAFA]">
                      {value}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 4. Botín destacado (lista horizontal con AlbionItemIcon y valor estimado) */}
        <div className="space-y-3 rounded-2xl border border-white/[0.07] bg-[#08080A]/45 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-400/10 text-[#E2B866]">
                <Gem className="h-4 w-4" />
              </div>
              <h4 className="text-[14.5px] font-semibold text-[#FAFAFA]">
                {t.homeHighlightedLootTitle}
              </h4>
              {session.highlightedLoot.length > 0 && (
                <span className="tabular-nums rounded-lg border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 text-[11.5px] font-semibold text-[#D4D4D8]">
                  {session.highlightedLoot.length}
                </span>
              )}
            </div>
          </div>

          {session.highlightedLoot.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl border border-dashed border-white/[0.09] bg-[#0B0B0E]/60 px-4 py-5 text-[13px] text-[#98989F]">
              <Gem className="h-4 w-4 shrink-0 text-[#E2B866]/65" />
              <span>{t.homeHighlightedLootEmpty}</span>
            </div>
          ) : (
            <div className="flex gap-3 overflow-x-auto pb-1">
              {session.highlightedLoot.map((item) => {
                const itemName =
                  language === "es" ? item.nameEs : item.nameEn;
                const sourceLabel =
                  item.source === "chest" ? t.homeSourceChest : t.homeSourceBag;

                return (
                  <div
                    key={item.id}
                    className="flex w-[210px] shrink-0 items-center gap-3 rounded-xl border border-white/[0.08] bg-[#0B0B0E]/82 p-3 transition-colors hover:border-[#E2B866]/30"
                  >
                    <div className="relative shrink-0">
                      <AlbionItemIcon
                        itemId={item.itemId}
                        quality={item.quality}
                        size={46}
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
                        <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10.5px] font-medium text-[#98989F]">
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

      {/* MOST USED WEAPONS (Real verified combat data) */}
      <Panel className="wl-stagger-3 space-y-4 p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.12] bg-white/[0.07] text-[#FAFAFA]">
              <Swords className="h-4 w-4" />
            </div>
            <h3 className="text-[16px] font-semibold tracking-tight text-[#FAFAFA]">
              {t.homeTopWeaponsTitle}
            </h3>
            {topWeapons.length > 0 && (
              <span className="tabular-nums rounded-lg border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 text-[11.5px] font-semibold text-[#D4D4D8]">
                Top {topWeapons.length}
              </span>
            )}
          </div>
        </div>

        {topWeapons.length === 0 ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#08080A]/55 px-4 py-5">
            <div className="flex items-center gap-3 text-[13.5px] font-medium text-[#98989F]">
              <Swords className="h-4 w-4 text-[#71717A]" />
              <span>
                {language === "es"
                  ? "Sin combates recientes"
                  : "No recent combats"}
              </span>
            </div>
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
          <div className="space-y-3">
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
                  className="group flex items-center gap-3.5 rounded-xl border border-white/[0.07] bg-[#08080A]/58 p-3 transition-all duration-150 hover:border-white/[0.15] hover:bg-[#17171A]/78"
                >
                  <span
                    className={`tabular-nums flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[11.5px] font-bold ${
                      idx === 0
                        ? "border border-amber-400/35 bg-amber-400/15 text-[#E2B866]"
                        : "border border-white/[0.08] bg-white/[0.05] text-[#98989F]"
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

                      <div className="tabular-nums flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[12px] font-semibold text-[#D4D4D8]">
                          <Swords className="h-3 w-3 text-[#98989F]" />
                          {weapon.uses}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] font-semibold ${
                            winPositive
                              ? "border-emerald-400/25 bg-emerald-400/12 text-[#34D399]"
                              : "border-rose-400/25 bg-rose-400/12 text-[#F87171]"
                          }`}
                        >
                          <Trophy className="h-3 w-3" />
                          {weapon.winRate}%
                        </span>
                      </div>
                    </div>

                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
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
