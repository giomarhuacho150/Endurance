import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AtSign,
  Coins,
  Compass,
  Crown,
  Fish,
  Flame,
  Hammer,
  Image as ImageIcon,
  MessageCircle,
  Pickaxe,
  RefreshCw,
  Search,
  Skull,
  Sparkles,
  Sprout,
  Swords,
  Trophy,
  Tv,
  X,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { BannerArt } from "../components/BannerArt";
import {
  Progression,
  Weapons,
  type Discipline,
} from "../components/ShowcaseCards";
import { formatGuildAlliance, KillDuel } from "../components/LoadoutPanel";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { MonthlyProfit } from "../components/MonthlyProfit";
import { PlayerAvatar } from "../components/PlayerAvatar";
import { ProfileBannerEditorModal } from "../components/ProfileBannerEditorModal";
import { InlineEmptyState, SubTabBar } from "../components/ui";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import {
  formatCompactFame,
  formatCompactSilver,
  formatHumanTimestamp,
  formatSilver,
  TEXT,
} from "../lib/i18n";
import {
  loadPlayerShowcase,
  preloadBannerGallery,
  resolveBannerUrl,
  savePlayerShowcase,
  type PlayerShowcasePrefs,
} from "../lib/profileShowcase";
import { subscribeListenerStatus } from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import {
  combatWeapon,
  computeTopWeapons,
  historicalWeapon,
  type TopWeaponStat,
  fallbackShortWeaponName,
  shortenWeaponName,
  weaponFamilyKey,
} from "../lib/weapons";
import type {
  AlbionServer,
  AppConfig,
  Language,
  PlayerCombatEntry,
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
  onOpenAvatarPicker: () => void;
  onNotify: (msg: string) => void;
}

type HomeSubTab = "summary" | "progression" | "profit";

const GLASS_PANEL = "rounded-xl border border-white/[0.08] bg-surface";

function friendlyWeaponLabel(
  weaponId: string | null | undefined,
  lang: Language,
): string {
  if (!weaponId) return lang === "es" ? "Sin arma" : "No weapon";
  return fallbackShortWeaponName(weaponFamilyKey(weaponId), lang);
}

function isSoloDuel(combat: PlayerCombatEntry): boolean {
  const participants = Number(combat.participants_count);
  return Number.isFinite(participants) && participants <= 1;
}

export function HomeView({
  language,
  config,
  activeServer,
  playerSnapshot,
  syncingPlayer,
  onSyncPlayer,
  onOpenAvatarPicker,
  onNotify,
}: HomeViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const displayName =
    playerSnapshot?.name ??
    config.region_sessions?.[activeServer]?.player_name ??
    config.player_name ??
    "";
  const [subTab, setSubTab] = useState<HomeSubTab>("summary");

  // Profile banner & optional contact links
  const [showcase, setShowcase] = useState<PlayerShowcasePrefs>(() =>
    loadPlayerShowcase(displayName),
  );
  const [bannerEditorOpen, setBannerEditorOpen] = useState(false);
  const [isLiveRunning, setIsLiveRunning] = useState(false);

  const combatRef = useRef<HTMLElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const [selectedWeapon, setSelectedWeapon] = useState<string | null>(null);
  const [history, setHistory] = useState<TopWeaponStat[]>([]);
  const [weaponFilter, setWeaponFilter] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Master-detail PvP inspector state
  const [pvpFilter, setPvpFilter] = useState<"all" | "kill" | "death">("all");
  const [pvpQuery, setPvpQuery] = useState("");
  const [selectedCombatId, setSelectedCombatId] = useState<number | null>(null);

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});

  useEffect(() => {
    setSyncError(null);
    setHistory([]);
    setSelectedWeapon(null);
    setWeaponFilter(null);
    setSelectedCombatId(null);
    setShowcase(loadPlayerShowcase(displayName));
  }, [displayName, activeServer]);

  useEffect(() => {
    let active = true;
    let unlistenStatus = () => {};

    api
      .getListenerStatus()
      .then((st) => {
        if (active) setIsLiveRunning(st.state === "connected");
      })
      .catch(() => {
        /* ignore outside Tauri */
      });

    void subscribeListenerStatus((st) => {
      if (active) setIsLiveRunning(st.state === "connected");
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenStatus = fn;
      }
    });

    return () => {
      active = false;
      unlistenStatus();
    };
  }, []);

  const combats = useMemo(
    () => playerSnapshot?.combats ?? [],
    [playerSnapshot],
  );

  // Render the regional snapshot immediately. A slow response must never
  // block profile sync or replace another account's data.
  useEffect(() => {
    if (!displayName) return;
    let active = true;
    api
      .weaponHistory(
        activeServer,
        displayName,
        combats.map((c) => c.event_id),
      )
      .then((rows) => {
        if (active) setHistory(rows?.map(historicalWeapon) ?? []);
      })
      .catch(() => {
        if (active) setHistory([]);
      });
    return () => {
      active = false;
    };
  }, [activeServer, displayName, combats]);

  const topWeapons = useMemo(
    () => (history.length ? history : computeTopWeapons(combats)),
    [history, combats],
  );
  const matchesWeapon = (c: PlayerCombatEntry, key: string) =>
    weaponFamilyKey(combatWeapon(c) ?? "") === key;

  function showRecentWeapon(key: string) {
    setWeaponFilter(key);
    setSelectedCombatId(null);
    setPvpFilter("all");
    setPvpQuery("");
    combatRef.current?.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }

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
          const hit = await api.lookupCatalogItem(w.baseItemId);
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

  const recentSummary = useMemo(() => {
    let kills = 0;
    let deaths = 0;
    let ipSum = 0;
    let ipCount = 0;

    for (const c of combats) {
      if (c.outcome === "kill") kills += 1;
      else deaths += 1;
      if (c.player_item_power > 2) {
        ipSum += c.player_item_power;
        ipCount += 1;
      }
    }

    const avgIp =
      ipCount > 0
        ? Math.round(ipSum / ipCount)
        : (playerSnapshot?.latest_item_power ?? 0);

    return { kills, deaths, avgIp };
  }, [combats, playerSnapshot?.latest_item_power]);

  const weaponCombats = useMemo(
    () =>
      weaponFilter
        ? combats.filter((c) => matchesWeapon(c, weaponFilter))
        : combats,
    [combats, weaponFilter],
  );
  const filteredCombats = useMemo(() => {
    const q = pvpQuery.trim().toLowerCase();
    return weaponCombats.filter((c) => {
      if (pvpFilter !== "all" && c.outcome !== pvpFilter) return false;
      if (q) {
        const matchName = c.opponent_name.toLowerCase().includes(q);
        const matchGuild = c.opponent_guild.toLowerCase().includes(q);
        const matchAlliance = c.opponent_alliance.toLowerCase().includes(q);
        if (!matchName && !matchGuild && !matchAlliance) return false;
      }
      return true;
    });
  }, [weaponCombats, pvpFilter, pvpQuery]);

  // Keep most recent filtered event selected automatically
  const activeCombat = useMemo(() => {
    if (filteredCombats.length === 0) return null;
    if (selectedCombatId !== null) {
      const hit = filteredCombats.find((c) => c.event_id === selectedCombatId);
      if (hit) return hit;
    }
    return filteredCombats[0];
  }, [filteredCombats, selectedCombatId]);

  function handleSaveShowcase(next: PlayerShowcasePrefs) {
    const saved = savePlayerShowcase(displayName, next);
    if (!saved) {
      onNotify(
        isEs
          ? "La portada era demasiado grande para el almacenamiento local."
          : "Banner was too large for local storage.",
      );
      return;
    }
    setShowcase(next);
    onNotify(isEs ? "Portada actualizada." : "Profile banner updated.");
  }

  async function handleQuickRefresh() {
    setSyncError(null);
    const targetServer = playerSnapshot?.server ?? activeServer;
    const targetName = playerSnapshot?.name ?? displayName;
    const targetId = playerSnapshot?.player_id ?? config.player_id ?? null;
    if (!targetName) return;

    const res = await onSyncPlayer(targetServer, targetName, targetId, {
      silentErrorToast: true,
    });
    if (!res.ok) {
      setSyncError(
        res.error ||
          (isEs
            ? "No se pudo actualizar el perfil desde Albion."
            : "Could not refresh profile from Albion."),
      );
    }
  }

  async function handleCopyDiscord() {
    if (!showcase.discord) return;
    if (await copyToClipboard(showcase.discord)) {
      onNotify(isEs ? "Discord copiado." : "Discord copied.");
    }
  }

  function handleOpenTwitch() {
    if (!showcase.twitch) return;
    const clean = showcase.twitch.trim();
    const url = /^https?:\/\//i.test(clean)
      ? clean
      : `https://twitch.tv/${clean.replace(/^@/, "")}`;
    void api.openExternalUrl(url);
  }

  async function handleSocialAction() {
    if (!showcase.social) return;
    const clean = showcase.social.trim();
    if (/^https?:\/\//i.test(clean)) {
      void api.openExternalUrl(clean);
      return;
    }
    if (await copyToClipboard(clean)) {
      onNotify(t.copied);
    }
  }

  // Verified Albion profile metrics
  const killFame = playerSnapshot?.kill_fame ?? 0;
  const pveFame =
    playerSnapshot?.lifetime_stats?.pve.total ?? playerSnapshot?.pve_fame ?? 0;
  const fameRatio = playerSnapshot?.fame_ratio ?? 0;
  const lifetimeStats = playerSnapshot?.lifetime_stats;
  const pveOutlands = lifetimeStats?.pve.outlands ?? 0;
  const pveAvalon = lifetimeStats?.pve.avalon ?? 0;
  const pveMists = lifetimeStats?.pve.mists ?? 0;
  const pveHellgate = lifetimeStats?.pve.hellgate ?? 0;
  const pveCorrupted = lifetimeStats?.pve.corrupted_dungeon ?? 0;
  const royalReported = lifetimeStats?.pve.royal;
  const pveRoyal =
    royalReported ??
    Math.max(
      0,
      pveFame -
        (pveOutlands + pveAvalon + pveMists + pveHellgate + pveCorrupted),
    );
  const gatheringFame = lifetimeStats?.gathering_total ?? 0;
  const craftingFame = lifetimeStats?.crafting_total ?? 0;
  const fishingFame = lifetimeStats?.fishing_fame ?? 0;
  const farmingFame = lifetimeStats?.farming_fame ?? 0;
  const fishingFarmingTotal = fishingFame + farmingFame;
  const professionsTotal = gatheringFame + craftingFame + fishingFarmingTotal;
  const lifetimeTotalFame = killFame + pveFame + professionsTotal;

  const disciplines: Discipline[] = [
    {
      label: isEs ? "Zona Negra" : "Outlands",
      value: pveOutlands,
      icon: Skull,
    },
    {
      label: isEs ? "Continente Real" : "Royal Continent",
      value: pveRoyal,
      icon: Crown,
      description:
        royalReported != null
          ? undefined
          : isEs
            ? "Estimación que incluye la fama PvE que Albion no asigna a otras zonas."
            : "Estimate including PvE fame Albion leaves unassigned to other zones.",
    },
    { label: "Avalon", value: pveAvalon, icon: Sparkles },
    {
      label: isEs ? "Nieblas" : "Mists",
      value: pveMists,
      icon: Compass,
    },
    {
      label: isEs ? "Corruptas" : "Corrupted",
      value: pveCorrupted,
      icon: Flame,
    },
    { label: "Hellgate", value: pveHellgate, icon: Swords },
    {
      label: isEs ? "Crafteo" : "Crafting",
      value: craftingFame,
      icon: Hammer,
    },
    {
      label: isEs ? "Recolección" : "Gathering",
      value: gatheringFame,
      icon: Pickaxe,
    },
    {
      label: isEs ? "Pesca" : "Fishing",
      value: fishingFame,
      icon: Fish,
    },
    {
      label: isEs ? "Agricultura" : "Farming",
      value: farmingFame,
      icon: Sprout,
    },
  ];

  const pveTooltip = useMemo(() => {
    const lines = [
      `${isEs ? "PvE total" : "Total PvE"}: ${formatSilver(pveFame, language)}`,
    ];
    if (pveOutlands > 0) {
      lines.push(
        `${isEs ? "Zona Negra" : "Outlands"}: ${formatSilver(pveOutlands, language)}`,
      );
    }
    if (pveAvalon > 0) {
      lines.push(`Avalon: ${formatSilver(pveAvalon, language)}`);
    }
    if (pveMists > 0) {
      lines.push(
        `${isEs ? "Nieblas" : "Mists"}: ${formatSilver(pveMists, language)}`,
      );
    }
    if (pveHellgate > 0) {
      lines.push(`Hellgate: ${formatSilver(pveHellgate, language)}`);
    }
    if (pveCorrupted > 0) {
      lines.push(
        `${isEs ? "Corruptas" : "Corrupted"}: ${formatSilver(pveCorrupted, language)}`,
      );
    }
    if (pveRoyal > 0) {
      lines.push(
        `${isEs ? "Continente Real" : "Royal Continent"}: ${formatSilver(pveRoyal, language)}`,
      );
    }
    return lines.join("\n");
  }, [
    isEs,
    language,
    pveFame,
    pveOutlands,
    pveAvalon,
    pveMists,
    pveHellgate,
    pveCorrupted,
    pveRoyal,
  ]);

  const guildName = playerSnapshot?.guild_name ?? null;
  const allianceName = playerSnapshot?.alliance_name ?? null;
  const guildFullDisplay =
    formatGuildAlliance(guildName, allianceName) ?? t.homeNoGuild;

  const recentKills = weaponFilter
    ? weaponCombats.filter((c) => c.outcome === "kill").length
    : (playerSnapshot?.recent_kills ?? recentSummary.kills);
  const recentDeaths = weaponFilter
    ? weaponCombats.length - recentKills
    : (playerSnapshot?.recent_deaths ?? recentSummary.deaths);
  const avgIpDisplay =
    recentSummary.avgIp > 2 ? formatSilver(recentSummary.avgIp, language) : "—";

  const avatarSrc = resolvePlayerAvatar(config, displayName);
  const avatarFrame = resolvePlayerAvatarFrame(config, displayName);
  const bannerUrl = resolveBannerUrl(showcase);
  const hasContactLinks = Boolean(
    showcase.discord || showcase.twitch || showcase.social,
  );

  // Derived Killer vs Victim info for the selected combat in the right inspector
  const inspectorDetails = useMemo(() => {
    if (!activeCombat) return null;
    const isKill = activeCombat.outcome === "kill";
    const playerGuild = formatGuildAlliance(guildName, allianceName);
    const oppGuild = formatGuildAlliance(
      activeCombat.opponent_guild,
      activeCombat.opponent_alliance,
    );

    const killerName = isKill ? displayName : activeCombat.opponent_name;
    const killerGuild = isKill ? playerGuild : oppGuild;
    const killerIp = isKill
      ? activeCombat.player_item_power
      : activeCombat.opponent_item_power;
    const killerEq = isKill
      ? activeCombat.player_equipment
      : activeCombat.opponent_equipment;

    const victimName = isKill ? activeCombat.opponent_name : displayName;
    const victimGuild = isKill ? oppGuild : playerGuild;
    const victimIp = isKill
      ? activeCombat.opponent_item_power
      : activeCombat.player_item_power;
    const victimEq = isKill
      ? activeCombat.opponent_equipment
      : activeCombat.player_equipment;

    return {
      isKill,
      killer: {
        name: killerName,
        guild: killerGuild,
        ip: killerIp,
        equipment: killerEq,
      },
      victim: {
        name: victimName,
        guild: victimGuild,
        ip: victimIp,
        equipment: victimEq,
      },
      estSilver: Math.max(0, activeCombat.estimated_gear_value ?? 0),
      timeInfo: formatHumanTimestamp(activeCombat.timestamp, language),
    };
  }, [activeCombat, displayName, guildName, allianceName, language]);

  const monthly = subTab === "profit";
  return (
    <div className="relative space-y-4">
      <section
        ref={heroRef}
        className="group/hero wl-animate-fade relative -mx-5 -mt-5 h-[clamp(284px,32vh,380px)] overflow-hidden xl:-mx-7"
      >
        <BannerArt src={bannerUrl} frame={showcase.frame} />
        {/* Gentle side framing preserving artwork clarity */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(90deg, rgba(18,20,27,0.65) 0%, rgba(18,20,27,0.40) 25%, rgba(18,20,27,0.04) 53%, rgba(18,20,27,0.35) 100%)",
          }}
        />
        {/* Progressive bottom scrim merging seamlessly into the global ambient backdrop */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(18,20,27,0.12) 0%, rgba(18,20,27,0.05) 38%, rgba(18,20,27,0.54) 70%, rgba(18,20,27,0.88) 100%)",
          }}
        />

        {/* Hero Content */}
        <div className="relative flex h-full w-full items-center px-5 xl:px-7">
          <div className="absolute top-4 right-5 z-10 flex gap-1.5 xl:right-7">
            <button
              type="button"
              onMouseEnter={() => preloadBannerGallery()}
              onFocus={() => preloadBannerGallery()}
              onClick={() => {
                preloadBannerGallery();
                setBannerEditorOpen(true);
              }}
              title={isEs ? "Editar portada" : "Edit banner"}
              aria-label={isEs ? "Editar portada" : "Edit banner"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.12] bg-canvas/65 px-2.5 text-[11.5px] font-medium text-zinc-200 opacity-90 transition-opacity duration-150 group-hover/hero:opacity-100 hover:border-white/[0.14] hover:bg-elevated/90 hover:text-white hover:opacity-100 focus-visible:opacity-100"
            >
              <ImageIcon className="h-3 w-3 text-zinc-300" />
              <span>{isEs ? "Editar portada" : "Edit banner"}</span>
            </button>

            <button
              type="button"
              disabled={syncingPlayer}
              onClick={() => void handleQuickRefresh()}
              title={t.homeSyncBtn}
              aria-label={t.homeSyncBtn}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.12] bg-canvas/65 text-zinc-200 opacity-90 transition-opacity duration-150 group-hover/hero:opacity-100 hover:border-white/[0.14] hover:bg-elevated/90 hover:text-white hover:opacity-100 focus-visible:opacity-100 disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {/* Main Identity Row + Dominant Unboxed Trophy Stats */}
          <div className="flex h-full w-full items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-4">
              <button
                type="button"
                data-portrait
                onClick={onOpenAvatarPicker}
                title={
                  isEs ? "Cambiar avatar y marco" : "Change avatar & frame"
                }
                className="group relative size-[210px] shrink-0 overflow-visible rounded-full bg-transparent wl-slide drop-shadow-[0_10px_18px_#0008] motion-safe:hover:[transform:scale(1.035)] focus-visible:outline-white"
              >
                <PlayerAvatar
                  src={avatarSrc}
                  playerName={displayName}
                  frame={avatarFrame}
                  size={210}
                />
                <div className="absolute inset-3 flex items-center justify-center rounded-full bg-canvas/65 opacity-0 transition-opacity group-hover:opacity-100">
                  <ImageIcon className="h-5 w-5 text-zinc-100" />
                </div>
              </button>

              <div className="min-w-0 space-y-2">
                <h1
                  className="font-display truncate text-[clamp(32px,3vw,54px)] font-bold leading-tight tracking-tight text-white drop-shadow-lg"
                  title={displayName}
                >
                  {displayName}
                </h1>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="truncate text-[15px] font-medium tracking-tight text-zinc-200 drop-shadow-[0_1px_10px_rgba(0,0,0,0.85)]">
                    {guildFullDisplay}
                  </span>

                  {isLiveRunning && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52B788] drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                      <span className="inline-flex h-2 w-2 rounded-full bg-[#52B788] ring-2 ring-[#52B788]/25" />
                      <span>{isEs ? "En vivo" : "Live"}</span>
                    </span>
                  )}
                </div>

                {hasContactLinks && (
                  <div className="flex items-center gap-2 pt-0.5 [&>button]:min-w-0 [&_span]:truncate text-[12px] text-zinc-300">
                    {showcase.discord && (
                      <button
                        type="button"
                        onClick={() => void handleCopyDiscord()}
                        title={isEs ? "Copiar Discord" : "Copy Discord"}
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-canvas/70 px-2.5 py-0.5 text-zinc-200 hover:border-white/[0.14] hover:text-white"
                      >
                        <MessageCircle className="h-3 w-3 text-zinc-400" />
                        <span>{showcase.discord}</span>
                      </button>
                    )}
                    {showcase.twitch && (
                      <button
                        type="button"
                        onClick={handleOpenTwitch}
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-canvas/70 px-2.5 py-0.5 text-zinc-200 hover:border-white/[0.14] hover:text-white"
                      >
                        <Tv className="h-3 w-3 text-zinc-400" />
                        <span>{showcase.twitch}</span>
                      </button>
                    )}
                    {showcase.social && (
                      <button
                        type="button"
                        onClick={() => void handleSocialAction()}
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-canvas/70 px-2.5 py-0.5 text-zinc-200 hover:border-white/[0.14] hover:text-white"
                      >
                        <AtSign className="h-3 w-3 text-zinc-400" />
                        <span>{showcase.social}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Dominant Unboxed Trophy Stats */}
            <div className="flex shrink-0 items-end self-end pb-9">
              <div
                title={formatSilver(killFame, language)}
                className="pr-4 xl:pr-7 2xl:pr-10"
              >
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {t.homePvpFame}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-[#D4B475] drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[34px] 2xl:text-[40px]">
                  {formatCompactFame(killFame)}
                </div>
              </div>

              <div
                title={pveTooltip}
                className="sm:border-l sm:border-white/[0.14] px-4 xl:px-7 2xl:px-10"
              >
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {t.homePveFame}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[34px] 2xl:text-[40px]">
                  {formatCompactFame(pveFame)}
                </div>
              </div>

              <div className="sm:border-l sm:border-white/[0.14] px-4 xl:px-7 2xl:px-10">
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {isEs ? "IP medio" : "Avg IP"}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[34px] 2xl:text-[40px]">
                  {avgIpDisplay}
                </div>
              </div>

              <div className="sm:border-l sm:border-white/[0.14] pl-4 xl:pl-7 2xl:pl-10">
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  Ratio
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[34px] 2xl:text-[40px]">
                  {fameRatio.toFixed(2)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ====================================================================
          CONTENT STAGE ABOVE AMBIENT WALLPAPER
         ==================================================================== */}
      <div className="relative space-y-6">
        {syncError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D9535F]/28 bg-surface/90 px-4 py-2.5 text-[13px] text-zinc-200"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-[#D9535F]" />
              <span>{syncError}</span>
            </div>
            <button
              type="button"
              disabled={syncingPlayer}
              onClick={() => void handleQuickRefresh()}
              className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1 text-[12px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
              <span>{isEs ? "Reintentar" : "Retry"}</span>
            </button>
          </div>
        )}

        <SubTabBar<HomeSubTab>
          activeTab={subTab}
          onChange={setSubTab}
          tabs={[
            {
              id: "summary",
              label: isEs ? "Resumen" : "Overview",
              icon: Swords,
            },
            {
              id: "progression",
              label: isEs ? "Trayectoria" : "Progression",
              icon: Trophy,
            },
            {
              id: "profit",
              label: isEs ? "Profit Mensual" : "Monthly profit",
              icon: Coins,
            },
          ]}
          right={
            playerSnapshot ? (
              <span className="tabular-nums text-[12px] text-zinc-400">
                {isEs ? "Fama total" : "Total fame"}{" "}
                <strong className="font-display ml-1 font-semibold text-[#D4B475]">
                  {formatCompactFame(lifetimeTotalFame)}
                </strong>
              </span>
            ) : undefined
          }
        />

        {monthly ? (
          <MonthlyProfit
            key={activeServer + displayName}
            server={activeServer}
            player={displayName}
            language={language}
          />
        ) : subTab === "summary" ? (
          <div className="space-y-9 pb-4 2xl:space-y-12">
            {/* ==============================================================
                1. ARMAS PRINCIPALES — BIG SIGNATURE ARSENAL STRIP
               ============================================================== */}
            <section className="wl-animate-card space-y-4">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-display text-xl font-semibold tracking-[-0.02em] text-zinc-100">
                  {isEs ? "Armas principales" : "Signature weapons"}
                </h2>
                {topWeapons.length > 0 && (
                  <span className="tabular-nums text-[12px] text-zinc-400">
                    {history.length
                      ? isEs
                        ? "Histórico · Murder Ledger"
                        : "Historical · Murder Ledger"
                      : isEs
                        ? "Recientes · Albion"
                        : "Recent · Albion"}
                  </span>
                )}
              </div>

              {topWeapons.length === 0 ? (
                <div className={GLASS_PANEL}>
                  <InlineEmptyState
                    message={
                      isEs
                        ? "Sin armas registradas en combates recientes."
                        : "No weapons recorded in recent fights."
                    }
                  />
                </div>
              ) : (
                <Weapons
                  weapons={topWeapons}
                  labels={resolvedWeaponNames}
                  language={language}
                  selected={selectedWeapon}
                  onSelect={setSelectedWeapon}
                  onRecent={
                    selectedWeapon &&
                    combats.some((c) => matchesWeapon(c, selectedWeapon))
                      ? showRecentWeapon
                      : undefined
                  }
                />
              )}
            </section>

            {/* ==============================================================
                2. COMBATES RECIENTES — MASTER-DETAIL COMBAT & INVENTORY INSPECTOR
               ============================================================== */}
            <section
              ref={combatRef}
              className="wl-animate-card scroll-mt-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-semibold tracking-[-0.02em] text-zinc-100">
                  {isEs ? "Combates recientes" : "Recent combats"}
                </h2>
                {weaponFilter && (
                  <button
                    type="button"
                    className="wl-animate-fade mr-auto flex items-center gap-2 text-xs text-zinc-300 hover:text-white"
                    onClick={() => setWeaponFilter(null)}
                  >
                    {fallbackShortWeaponName(weaponFilter, language)}{" "}
                    <X size={14} />
                  </button>
                )}
                <span className="tabular-nums text-[12px] text-zinc-400">
                  {recentKills} {isEs ? "bajas" : "kills"} · {recentDeaths}{" "}
                  {isEs ? "muertes" : "deaths"}
                </span>
              </div>

              <div className="grid grid-cols-1 items-start gap-6 min-[1220px]:grid-cols-[minmax(340px,31%)_minmax(0,1fr)]">
                {/* LEFT COLUMN: Clean Selectable List */}
                <div
                  className={`${GLASS_PANEL} flex flex-col overflow-hidden self-start`}
                >
                  <div className="space-y-2.5 border-b border-white/[0.08] bg-inset/70 p-3.5">
                    <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-canvas/90 p-0.5">
                      {(
                        [
                          ["all", `${t.combatsAll} (${weaponCombats.length})`],
                          ["kill", `${t.combatsKills} (${recentKills})`],
                          ["death", `${t.combatsDeaths} (${recentDeaths})`],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setPvpFilter(key)}
                          className={`tabular-nums flex-1 rounded-md px-2 py-1 text-[12px] ${
                            pvpFilter === key
                              ? "bg-zinc-100 font-semibold text-zinc-950"
                              : "font-medium text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="relative">
                      <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-400" />
                      <input
                        value={pvpQuery}
                        onChange={(e) => setPvpQuery(e.target.value)}
                        placeholder={
                          isEs
                            ? "Buscar rival, gremio o alianza..."
                            : "Search opponent, guild or alliance..."
                        }
                        className="wl-input w-full rounded-md py-1.5 pr-7 pl-8 text-[12.5px]"
                      />
                      {pvpQuery && (
                        <button
                          type="button"
                          onClick={() => setPvpQuery("")}
                          aria-label={isEs ? "Limpiar" : "Clear"}
                          className="absolute top-2 right-2 text-zinc-400 hover:text-zinc-200"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {filteredCombats.length === 0 ? (
                    <InlineEmptyState
                      message={
                        combats.length === 0
                          ? isEs
                            ? "Sin combates registrados."
                            : "No combats recorded."
                          : isEs
                            ? "Sin resultados para este filtro."
                            : "No matches for this filter."
                      }
                      action={
                        combats.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setPvpFilter("all");
                              setPvpQuery("");
                            }}
                            className="wl-btn-secondary rounded-md px-2.5 py-1 text-[12px]"
                          >
                            {isEs ? "Limpiar" : "Clear"}
                          </button>
                        ) : undefined
                      }
                    />
                  ) : (
                    <div
                      key={weaponFilter}
                      className="wl-animate-fade max-h-[clamp(440px,54vh,660px)] divide-y divide-white/[0.06] overflow-y-auto"
                    >
                      {filteredCombats.map((combat) => {
                        const isKill = combat.outcome === "kill";
                        const isSelected =
                          activeCombat?.event_id === combat.event_id;
                        const combatTime = formatHumanTimestamp(
                          combat.timestamp,
                          language,
                        );
                        const oppGuild = formatGuildAlliance(
                          combat.opponent_guild,
                          combat.opponent_alliance,
                        );
                        const weaponName = friendlyWeaponLabel(
                          combat.player_weapon,
                          language,
                        );
                        const estSilver = Math.max(
                          0,
                          combat.estimated_gear_value ?? 0,
                        );

                        return (
                          <button
                            key={combat.event_id}
                            type="button"
                            onClick={() => setSelectedCombatId(combat.event_id)}
                            className={`group/fight relative flex w-full items-center gap-3 px-4 py-3 text-left ${
                              isSelected
                                ? "bg-elevated/95"
                                : "hover:bg-white/[0.03]"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`absolute inset-y-0 left-0 w-[2px] transition-opacity ${
                                isKill ? "bg-[#52B788]" : "bg-[#D9535F]"
                              } ${
                                isSelected
                                  ? "opacity-100"
                                  : "opacity-55 group-hover/fight:opacity-95"
                              }`}
                            />

                            <AlbionItemIcon
                              itemId={combat.player_weapon ?? ""}
                              quality={combat.player_weapon_quality}
                              size={42}
                              alt={weaponName}
                              className="!h-[42px] !w-[42px] shrink-0"
                            />

                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline gap-1.5">
                                <span
                                  className={`truncate text-[14.5px] font-semibold leading-snug ${
                                    isSelected ? "text-white" : "text-zinc-100"
                                  }`}
                                >
                                  {combat.opponent_name}
                                </span>
                                {isSoloDuel(combat) && (
                                  <span className="shrink-0 text-[11px] font-medium text-zinc-400">
                                    · 1v1
                                  </span>
                                )}
                              </div>

                              <div className="tabular-nums mt-0.5 flex items-center gap-1.5 truncate text-[12px]">
                                <span
                                  className={`shrink-0 font-semibold ${
                                    isKill ? "text-[#52B788]" : "text-[#D9535F]"
                                  }`}
                                >
                                  {isKill
                                    ? isEs
                                      ? "Baja"
                                      : "Kill"
                                    : isEs
                                      ? "Muerte"
                                      : "Death"}
                                </span>
                                <span className="text-zinc-400">·</span>
                                <span
                                  title={combatTime.exactUtc}
                                  className="shrink-0 text-zinc-400"
                                >
                                  {combatTime.label}
                                </span>
                                {oppGuild && (
                                  <>
                                    <span className="text-zinc-400">·</span>
                                    <span className="truncate text-zinc-400">
                                      {oppGuild}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="tabular-nums shrink-0 text-right">
                              <div
                                className={`text-[13.5px] font-semibold leading-tight ${
                                  isKill ? "text-[#52B788]" : "text-[#D9535F]"
                                }`}
                              >
                                {isKill ? "+" : "-"}
                                {formatCompactFame(combat.fame)}
                              </div>
                              <div className="mt-0.5 text-[11.5px] font-medium text-[#D4B475]/90">
                                {estSilver > 0
                                  ? `~${formatCompactSilver(estSilver, language)}`
                                  : "—"}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* RIGHT COLUMN: Full Combat & Inventory Inspector (sized cleanly to content) */}
                <div className={`${GLASS_PANEL} self-start overflow-hidden`}>
                  {!activeCombat || !inspectorDetails ? (
                    <div className="flex items-center justify-center px-6 py-12 text-center text-[13.5px] text-zinc-400">
                      {isEs
                        ? "Selecciona un combate para inspeccionar el equipamiento y el inventario."
                        : "Select a fight to inspect full loadouts and victim inventory."}
                    </div>
                  ) : (
                    <div key={activeCombat.event_id}>
                      <div className="flex items-center gap-2 border-b border-white/[0.08] bg-inset px-5 py-3 text-xs text-zinc-400">
                        <span
                          className={
                            inspectorDetails.isKill
                              ? "font-semibold text-[#52B788]"
                              : "font-semibold text-[#D9535F]"
                          }
                        >
                          {inspectorDetails.isKill
                            ? isEs
                              ? "Baja"
                              : "Kill"
                            : isEs
                              ? "Muerte"
                              : "Death"}
                        </span>
                        <time title={inspectorDetails.timeInfo.exactUtc}>
                          {inspectorDetails.timeInfo.label}
                        </time>
                        {inspectorDetails.estSilver > 0 && (
                          <span className="ml-auto">
                            {isEs ? "Equipo perdido" : "Gear lost"}{" "}
                            <strong className="ml-1 text-[#D4B475]">
                              ~
                              {formatSilver(
                                inspectorDetails.estSilver,
                                language,
                              )}{" "}
                              {isEs ? "plata" : "silver"}
                            </strong>
                          </span>
                        )}
                      </div>
                      <KillDuel
                        language={language}
                        killer={inspectorDetails.killer}
                        victim={inspectorDetails.victim}
                        fame={activeCombat.fame}
                        participants={activeCombat.participants_count}
                        assists={activeCombat.assists}
                        groupMembers={activeCombat.group_members}
                        reportedParticipants={
                          activeCombat.reported_participants
                        }
                        inventory={activeCombat.victim_inventory}
                      />
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        ) : (
          <Progression disciplines={disciplines} language={language} />
        )}
      </div>

      {/* Profile Banner & Contact Links Editor Modal */}
      <ProfileBannerEditorModal
        heroRef={heroRef}
        open={bannerEditorOpen}
        language={language}
        prefs={showcase}
        onSave={handleSaveShowcase}
        onClose={() => setBannerEditorOpen(false)}
      />
    </div>
  );
}
