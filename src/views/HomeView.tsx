import {
  Activity,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AtSign,
  Image as ImageIcon,
  MessageCircle,
  Search,
  Skull,
  Swords,
  Tv,
  X,
} from "lucide-react";
import {
  Progression,
  type Discipline,
} from "../components/ShowcaseCards";
import { formatGuildAlliance, KillDuel } from "../components/LoadoutPanel";
import {
  AlbionItemIcon,
  buildAlbionItemIconUrl,
} from "../components/AlbionItemIcon";
import { MonthlyProfit } from "../components/MonthlyProfit";
import { PlayerAvatar } from "../components/PlayerAvatar";
import { ProfileBannerEditorModal } from "../components/ProfileBannerEditorModal";
import { SlidingIndicator } from "../components/TopNav";
import { InlineEmptyState } from "../components/ui";
import { DEFAULT_PROFILE_BANNER, resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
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
  savePlayerShowcase,
  type PlayerShowcasePrefs,
} from "../lib/profileShowcase";
import { subscribeListenerStatus } from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import {
  computeTopWeapons,
  historicalWeapon,
  type TopWeaponStat,
  fallbackShortWeaponName,
  weaponFamilyKey,
} from "../lib/weapons";
import type {
  AlbionServer,
  AppConfig,
  Language,
  PlayerCombatEntry,
  PlayerProfileSnapshot,
} from "../types/endurance";

interface HomeViewProps {
  language: Language;
  config: AppConfig;
  activeServer: AlbionServer;
  playerSnapshot: PlayerProfileSnapshot | null;
  onOpenAvatarPicker: () => void;
  onNotify: (msg: string) => void;
}

type HomeSubTab = "progression" | "combats" | "profit";

const HERO_TEXT_SHADOW =
  "0 1px 2px rgba(10,14,22,0.95), 0 0 5px rgba(10,14,22,0.9), 0 2px 12px rgba(10,14,22,0.75)";

export const HOME_ART = {
  outlands: "/assets/banners/banner-16.jpg",
  avalon: "/assets/banners/banner-13.jpg",
  royal: "/assets/banners/banner-05.jpg",
  mists: "/assets/banners/banner-20.jpg",
  corrupted: "/assets/banners/banner-21.jpg",
  hellgate: "/assets/banners/banner-27.png",
  crafting: "/assets/banners/banner-02.jpg",
  gathering: "/assets/banners/banner-23.jpg",
  fishing: "/assets/banners/banner-15.jpg",
  farming: "/assets/banners/banner-26.jpg",
} as const;

export const DEFAULT_HOME_COVER = DEFAULT_PROFILE_BANNER;

// Keep the fixed painting and the crop editor's measured hero in sync.
export const HERO_DIMENSIONS =
  "[--endurance-hero:clamp(312px,38vh,444px)] [--endurance-dissolve:136px]";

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
  const [subTab, setSubTab] = useState<HomeSubTab>("progression");

  // Profile banner & optional contact links
  const [showcase, setShowcase] = useState<PlayerShowcasePrefs>(() =>
    loadPlayerShowcase(displayName),
  );
  // The editor resets its draft when prefs change, so keep the fallback stable.
  const editorPrefs = useMemo(
    () => showcase.bannerUrl ? showcase : { ...showcase, bannerUrl: DEFAULT_HOME_COVER },
    [showcase],
  );
  const [bannerEditorOpen, setBannerEditorOpen] = useState(false);
  const [isLiveRunning, setIsLiveRunning] = useState(false);

  const heroRef = useRef<HTMLElement>(null);
  const [history, setHistory] = useState<TopWeaponStat[]>([]);

  // Continuously blend the hero horizon and header opacity with natural page
  // scroll via CSS variables (no React re-renders or abrupt threshold snaps).
  useLayoutEffect(() => {
    const hero = heroRef.current;
    if (!hero) return;
    const scroller = hero.closest("main");
    const shell = hero.closest<HTMLElement>(".wl-shell");
    if (!scroller || !shell) return;

    let rafId = 0;
    const sync = () => {
      rafId = 0;
      const inner = hero.firstElementChild as HTMLElement | null;
      const span = Math.max(180, inner?.offsetHeight ?? 320);
      const progress = Math.min(1, Math.max(0, scroller.scrollTop / span));
      const horizonOpacity = 1 - progress * 0.82;
      const heroOpacity = Math.max(
        0,
        Math.min(1, 1 - Math.max(0, progress - 0.15) / 0.72),
      );
      shell.style.setProperty(
        "--endurance-horizon-opacity",
        horizonOpacity.toFixed(4),
      );
      hero.style.setProperty("--endurance-hero-opacity", heroOpacity.toFixed(4));
    };

    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(sync);
    };

    sync();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const resizeObserver = new ResizeObserver(onScroll);
    resizeObserver.observe(hero);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      scroller.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      shell.style.removeProperty("--endurance-horizon-opacity");
      hero.style.removeProperty("--endurance-hero-opacity");
    };
  }, []);

  // Master-detail PvP inspector state
  const [pvpFilter, setPvpFilter] = useState<"all" | "kill" | "death">("all");
  const [pvpQuery, setPvpQuery] = useState("");
  const [selectedCombatId, setSelectedCombatId] = useState<number | null>(null);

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
        // Retain the last successful history for this player on reconnect.
      });
    return () => {
      active = false;
    };
  }, [activeServer, displayName, combats]);

  const topWeapons = useMemo(
    () =>
      history.length
        ? [...history].sort((a, b) => b.uses - a.uses).slice(0, 5)
        : computeTopWeapons(combats, 5),
    [history, combats],
  );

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

  const filteredCombats = useMemo(() => {
    const q = pvpQuery.trim().toLowerCase();
    return combats.filter((c) => {
      if (pvpFilter !== "all" && c.outcome !== pvpFilter) return false;
      if (q) {
        const matchName = c.opponent_name.toLowerCase().includes(q);
        const matchGuild = c.opponent_guild.toLowerCase().includes(q);
        const matchAlliance = c.opponent_alliance.toLowerCase().includes(q);
        if (!matchName && !matchGuild && !matchAlliance) return false;
      }
      return true;
    });
  }, [combats, pvpFilter, pvpQuery]);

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
          ? "No se pudo guardar la portada."
          : "Could not save the banner.",
      );
      return;
    }
    setShowcase(next);
    onNotify(isEs ? "Portada actualizada." : "Profile banner updated.");
  }

  async function handleCopyDiscord() {
    if (!showcase.discord) return;
    if (await copyToClipboard(showcase.discord)) {
      onNotify(isEs ? "Discord copiado." : "Discord copied.");
    }
  }

  async function handleOpenTwitch() {
    if (!showcase.twitch) return;
    const clean = showcase.twitch.trim();
    const url = /^https?:\/\//i.test(clean)
      ? clean
      : `https://twitch.tv/${clean.replace(/^@/, "")}`;
    try {
      await api.openExternalUrl(url);
      onNotify(isEs ? "Abierto en tu navegador" : "Opened in your browser");
    } catch {
      onNotify(isEs ? "No se pudo abrir el navegador." : "Could not open browser.");
    }
  }

  async function handleSocialAction() {
    if (!showcase.social) return;
    const clean = showcase.social.trim();
    if (/^https?:\/\//i.test(clean)) {
      try {
        await api.openExternalUrl(clean);
        onNotify(isEs ? "Abierto en tu navegador" : "Opened in your browser");
      } catch {
        onNotify(isEs ? "No se pudo abrir el navegador." : "Could not open browser.");
      }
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
  const pveRoyal = lifetimeStats?.pve.royal;
  const gatheringFame = lifetimeStats?.gathering_total ?? 0;
  const craftingFame = lifetimeStats?.crafting_total ?? 0;
  const fishingFame = lifetimeStats?.fishing_fame ?? 0;
  const farmingFame = lifetimeStats?.farming_fame ?? 0;
  const fishingFarmingTotal = fishingFame + farmingFame;
  const professionsTotal = gatheringFame + craftingFame + fishingFarmingTotal;
  const lifetimeTotalFame = killFame + pveFame + professionsTotal;

  const disciplines = useMemo<Discipline[]>(() => {
    const blackZoneDiscipline: Discipline = {
      label: isEs ? "Zona Negra" : "Outlands",
      value: lifetimeStats ? pveOutlands : undefined,
      art: HOME_ART.outlands,
    };
    const otherDisciplines: Discipline[] = [
      {
        label: "Avalon",
        value: lifetimeStats ? pveAvalon : undefined,
        art: HOME_ART.avalon,
      },
      {
        label: isEs ? "Continente Real" : "Royal Continent",
        value: lifetimeStats ? pveRoyal : undefined,
        art: HOME_ART.royal,
        crop: "castle",
      },
      {
        label: isEs ? "Nieblas" : "Mists",
        value: lifetimeStats ? pveMists : undefined,
        art: HOME_ART.mists,
      },
      {
        label: isEs ? "Corruptas" : "Corrupted",
        value: lifetimeStats ? pveCorrupted : undefined,
        art: HOME_ART.corrupted,
        crop: "dragon",
      },
      {
        label: "Hellgate",
        value: lifetimeStats ? pveHellgate : undefined,
        art: HOME_ART.hellgate,
      },
      {
        label: isEs ? "Crafteo" : "Crafting",
        value: lifetimeStats ? craftingFame : undefined,
        art: HOME_ART.crafting,
      },
      {
        label: isEs ? "Recolección" : "Gathering",
        value: lifetimeStats ? gatheringFame : undefined,
        art: HOME_ART.gathering,
      },
      {
        label: isEs ? "Pesca" : "Fishing",
        value: lifetimeStats ? fishingFame : undefined,
        art: HOME_ART.fishing,
      },
      {
        label: isEs ? "Agricultura" : "Farming",
        value: lifetimeStats ? farmingFame : undefined,
        art: HOME_ART.farming,
      },
    ];
    let spotlightIdx = 0;
    let spotlightVal = otherDisciplines[0].value ?? -1;
    for (let i = 1; i < otherDisciplines.length; i += 1) {
      const val = otherDisciplines[i].value ?? -1;
      if (val > spotlightVal) {
        spotlightVal = val;
        spotlightIdx = i;
      }
    }
    return [
      blackZoneDiscipline,
      otherDisciplines[spotlightIdx],
      ...otherDisciplines.filter((_, idx) => idx !== spotlightIdx),
    ];
  }, [
    isEs, lifetimeStats, pveOutlands, pveAvalon, pveRoyal, pveMists,
    pveCorrupted, pveHellgate, craftingFame, gatheringFame, fishingFame, farmingFame,
  ]);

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
    if (pveRoyal != null && pveRoyal > 0) {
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
  const allianceName = playerSnapshot?.allianceTag?.trim() || playerSnapshot?.alliance_name || null;
  const guildFullDisplay =
    formatGuildAlliance(guildName, allianceName) ?? t.homeNoGuild;

  const recentKills = playerSnapshot?.recent_kills ?? recentSummary.kills;
  const recentDeaths = playerSnapshot?.recent_deaths ?? recentSummary.deaths;
  const avgIpDisplay =
    recentSummary.avgIp > 2 ? formatSilver(recentSummary.avgIp, language) : "—";

  const avatarSrc = resolvePlayerAvatar(config, displayName);
  const avatarFrame = resolvePlayerAvatarFrame(config, displayName);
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

  const outcomeLabel = (kill: boolean) =>
    kill ? (isEs ? "Asesinato" : "Kill") : (isEs ? "Muerte" : "Death");
  const metrics = [
    { label: t.homePvpFame, value: formatCompactFame(killFame), title: formatSilver(killFame, language) },
    { label: t.homePveFame, value: formatCompactFame(pveFame), title: pveTooltip },
    { label: isEs ? "IP medio" : "Avg IP", value: avgIpDisplay },
    { label: "Ratio", value: fameRatio.toFixed(2) },
  ];
  const tabs = [
    { id: "progression", label: isEs ? "Trayectoria" : "Progression" },
    { id: "combats", label: isEs ? "Combates" : "Combats" },
    { id: "profit", label: isEs ? "Profit Mensual" : "Monthly profit" },
  ] as const;

  return (
    <div className="endurance-home relative w-full">
      <section
        ref={heroRef}
        className={`${HERO_DIMENSIONS} endurance-hero relative -mx-5 xl:-mx-7`}
      >
        <div className="endurance-hero-content relative flex min-h-[var(--endurance-hero)] items-end px-5 pt-14 pb-6 xl:px-7">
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
            className="endurance-glass endurance-sunlight-hover endurance-press absolute top-4 right-5 z-10 inline-flex h-8 items-center gap-2 rounded-full px-3 text-xs font-medium text-zinc-200 hover:text-ice xl:right-7"
          >
            <ImageIcon className="h-3 w-3 text-zinc-300" />
            <span>{isEs ? "Editar portada" : "Edit banner"}</span>
          </button>

          {/* Main Identity Row + Dominant Unboxed Trophy Stats */}
          <div className="flex w-full flex-col items-start justify-between gap-5 lg:flex-row lg:items-center">
            <div className="flex min-w-0 max-w-full items-center gap-4">
              <button
                type="button"
                data-portrait
                onClick={onOpenAvatarPicker}
                title={
                  isEs ? "Cambiar avatar y marco" : "Change avatar & frame"
                }
                className="endurance-portrait endurance-press group relative size-[clamp(144px,13vw,210px)] shrink-0 rounded-full"
              >
                <PlayerAvatar
                  src={avatarSrc}
                  playerName={displayName}
                  frame={avatarFrame}
                  className="size-full"
                />
                <div className="absolute inset-3 flex items-center justify-center rounded-full bg-canvas/65 opacity-0 transition-opacity group-hover:opacity-100">
                  <ImageIcon className="h-5 w-5 text-zinc-100" />
                </div>
              </button>

              <div
                className="relative isolate min-w-0 space-y-2"
                style={{ textShadow: HERO_TEXT_SHADOW }}
              >
                <span
                  aria-hidden
                  className="pointer-events-none absolute -inset-x-14 -inset-y-8 -z-10 bg-[radial-gradient(ellipse,rgba(9,12,18,0.66),transparent_72%)]"
                />
                <h1
                  className="font-display selectable-text truncate text-[clamp(34px,3.4vw,60px)] font-bold leading-tight tracking-[-0.02em] text-white"
                  title={displayName}
                >
                  {displayName}
                </h1>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="truncate text-[15px] font-medium tracking-[-0.02em] text-zinc-100">
                    {guildFullDisplay}
                  </span>

                  {isLiveRunning && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ice">
                      <span className="inline-flex h-2 w-2 rounded-full bg-ice ring-2 ring-ice/25" />
                      <span>{isEs ? "En vivo" : "Live"}</span>
                    </span>
                  )}
                </div>

                {playerSnapshot && (
                  <div
                    className="text-[13px] font-medium text-zinc-100 tabular-nums drop-shadow-[0_1px_2px_rgba(10,14,22,0.75)]"
                    title={formatSilver(lifetimeTotalFame, language)}
                  >
                    <strong className="font-display text-base font-semibold tracking-[-0.02em]">
                      {formatCompactFame(lifetimeTotalFame)}
                    </strong>{" "}
                    {isEs ? "fama total" : "total fame"}
                  </div>
                )}

                {hasContactLinks && (
                  <div className="flex items-center gap-2 pt-0.5 [&>button]:min-w-0 [&_span]:truncate text-[12px] text-zinc-300">
                    {showcase.discord && (
                      <button
                        type="button"
                        onClick={() => void handleCopyDiscord()}
                        title={isEs ? "Copiar Discord" : "Copy Discord"}
                        className="inline-flex items-center gap-1.5 endurance-glass endurance-sunlight-hover relative rounded px-2.5 py-0.5 text-zinc-100 hover:text-ice"
                      >
                        <MessageCircle className="h-3 w-3 text-slate-200" />
                        <span>{showcase.discord}</span>
                      </button>
                    )}
                    {showcase.twitch && (
                      <button
                        type="button"
                        onClick={handleOpenTwitch}
                        className="inline-flex items-center gap-1.5 endurance-glass endurance-sunlight-hover relative rounded px-2.5 py-0.5 text-zinc-100 hover:text-ice"
                      >
                        <Tv className="h-3 w-3 text-slate-200" />
                        <span>{showcase.twitch}</span>
                      </button>
                    )}
                    {showcase.social && (
                      <button
                        type="button"
                        onClick={() => void handleSocialAction()}
                        className="inline-flex items-center gap-1.5 endurance-glass endurance-sunlight-hover relative rounded px-2.5 py-0.5 text-zinc-100 hover:text-ice"
                      >
                        <AtSign className="h-3 w-3 text-slate-200" />
                        <span>{showcase.social}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            <dl
              className="relative isolate flex shrink-0 self-end before:pointer-events-none before:absolute before:-inset-x-5 before:-inset-y-10 before:-z-10 before:bg-[radial-gradient(ellipse,#090c1299,transparent_72%)] divide-x divide-white/20 pb-3 tabular-nums"
              style={{ textShadow: HERO_TEXT_SHADOW }}
            >
              {metrics.map(({ label, value, title }) => (
                <div key={label} title={title} className="px-4 first:pl-0 last:pr-0 xl:px-7 2xl:px-10">
                  <dt className="text-[13px] font-medium text-slate-200">{label}</dt>
                  <dd className="font-display mt-2 text-[clamp(28px,2.4vw,44px)] font-bold leading-none text-white">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      <div className="relative space-y-6">
        <nav
          aria-label={isEs ? "Perfil" : "Profile"}
          className="endurance-glass relative flex w-fit max-w-full gap-1 rounded-full p-1"
        >
          <SlidingIndicator active={subTab} />
          {tabs.map(({ id, label }) => (
            <button
              type="button"
              key={id}
              aria-pressed={id === subTab}
              onClick={() => setSubTab(id)}
              className="endurance-press relative flex items-center gap-2 rounded-full px-4 py-2.5 text-[13px] font-semibold text-slate-100 hover:text-ice aria-pressed:text-ice xl:px-6"
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="w-full">
          <Activity mode={subTab === "progression" ? "visible" : "hidden"}>
            <Progression disciplines={disciplines} language={language} />
          </Activity>
          {subTab === "profit" ? (
            <div className="endurance-monthly">
              <MonthlyProfit
                key={activeServer + displayName}
                server={activeServer}
                player={displayName}
                language={language}
              />
            </div>
          ) : subTab === "combats" ? (
            <div className="space-y-5 pb-4">
              {topWeapons.length > 0 && (
                <section className="endurance-enter stagger-2">
                  <h2 className="font-display text-xl font-semibold text-white xl:text-2xl">
                    {isEs ? "Armas más usadas" : "Most used weapons"}
                  </h2>
                  <ul className="mx-auto mt-5 flex max-w-4xl justify-center gap-7 xl:gap-11">
                    {topWeapons.map((weapon) => {
                      const name = fallbackShortWeaponName(weapon.familyKey, language);
                      return (
                        <li
                          key={weapon.familyKey}
                          tabIndex={0}
                          aria-label={name}
                          className="endurance-weapon relative isolate flex min-w-0 w-24 justify-center xl:w-28 pt-3 pb-9"
                        >
                          <AlbionItemIcon
                            itemId={weapon.sampleItemId}
                            quality={weapon.quality}
                            size={112}
                            alt={name}
                            fallbackIcon={Swords}
                            className="endurance-weapon-art h-24! w-24! max-w-full rounded-none! border-0! bg-transparent! drop-shadow-[0_6px_14px_rgba(0,0,0,0.28)] xl:h-28! xl:w-28! [&>span]:hidden"
                          />
                          <span aria-hidden className="endurance-weapon-name absolute -inset-x-3 bottom-1 z-10 flex h-9 items-center justify-center text-center text-xs leading-tight font-semibold text-ice xl:text-sm">
                            {name}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              <section className="space-y-4 tabular-nums">
                <h2 className="font-display text-xl font-semibold tracking-[-0.02em] text-zinc-100 xl:text-2xl">
                  {isEs ? "Combates recientes" : "Recent combats"}
                </h2>

                <div className="grid grid-cols-1 items-start gap-5 min-[1120px]:grid-cols-[clamp(352px,30%,480px)_minmax(0,1fr)]">
                  {/* LEFT COLUMN: Clean Selectable List */}
                  <div
                    className="endurance-glass flex flex-col overflow-hidden rounded-2xl"
                  >
                    <div className="space-y-2.5 border-b border-white/[0.08] p-3.5">
                      <div className="relative flex items-center rounded-full bg-white/5 p-1">
                        <SlidingIndicator active={pvpFilter} />
                        {(
                          [
                            ["all", `${t.combatsAll} (${combats.length})`],
                            ["kill", `${isEs ? "Asesinatos" : t.combatsKills} (${recentKills})`],
                            ["death", `${t.combatsDeaths} (${recentDeaths})`],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setPvpFilter(key)}
                            aria-pressed={pvpFilter === key}
                            className="endurance-press relative grow whitespace-nowrap rounded-full px-1 py-2 text-xs font-semibold text-slate-100 hover:text-ice aria-pressed:text-ice"
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="relative">
                        <Search className="pointer-events-none absolute top-3 left-3 h-3.5 w-3.5 text-slate-200" />
                        <input
                          value={pvpQuery}
                          onChange={(e) => setPvpQuery(e.target.value)}
                          placeholder={
                            isEs
                              ? "Buscar rival, gremio o alianza..."
                              : "Search opponent, guild or alliance..."
                          }
                          aria-label={isEs ? "Buscar combates" : "Search fights"}
                          className="w-full rounded-xl border border-white/10 bg-white/5 py-2 pr-8 pl-9 text-[13px] placeholder:text-slate-200"
                        />
                        {pvpQuery && (
                          <button
                            type="button"
                            onClick={() => setPvpQuery("")}
                            aria-label={isEs ? "Limpiar" : "Clear"}
                            className="absolute top-3 right-3 text-slate-200 hover:text-ice"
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
                        className="wl-animate-fade max-h-[clamp(480px,62vh,800px)] divide-y divide-white/[0.06] overflow-y-auto overscroll-contain"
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
                          const playerWeaponId =
                            combat.player_weapon?.trim() ||
                            combat.player_equipment?.MainHand?.Type?.trim() ||
                            "";
                          const opponentWeaponId =
                            combat.opponent_weapon?.trim() ||
                            combat.opponent_equipment?.MainHand?.Type?.trim() ||
                            "";
                          const displayWeaponId =
                            playerWeaponId || opponentWeaponId;
                          const displayWeaponQuality = playerWeaponId
                            ? (combat.player_weapon_quality ||
                              combat.player_equipment?.MainHand?.Quality ||
                              1)
                            : (combat.opponent_weapon_quality ||
                              combat.opponent_equipment?.MainHand?.Quality ||
                              1);
                          const hasWeaponIcon = Boolean(
                            displayWeaponId &&
                              buildAlbionItemIconUrl(
                                displayWeaponId,
                                displayWeaponQuality,
                                128,
                              ),
                          );
                          const weaponName = friendlyWeaponLabel(
                            displayWeaponId || null,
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
                              aria-pressed={isSelected}
                              className={`endurance-sunlight-hover relative isolate flex w-full items-center gap-3 px-4 py-3 text-left ${isSelected ? "endurance-sunlight-active" : ""}`}
                            >
                              <span
                                aria-hidden
                                className={`absolute inset-y-0 left-0 z-10 w-[2px] ${isKill ? "bg-emerald-400" : "bg-rose-500"}`}
                              />
                              {hasWeaponIcon ? (
                                <AlbionItemIcon
                                  itemId={displayWeaponId}
                                  quality={displayWeaponQuality}
                                  size={48}
                                  alt={weaponName}
                                  fallbackIcon={isKill ? Swords : Skull}
                                  className="shrink-0 border-0! bg-transparent!"
                                />
                              ) : (
                                <span
                                  role="img"
                                  aria-label={weaponName}
                                  title={weaponName}
                                  className={`inline-grid size-12 shrink-0 place-items-center rounded-xl border ${
                                    isKill
                                      ? "border-emerald-400/20 bg-emerald-400/[0.08] text-emerald-300/80"
                                      : "border-rose-400/20 bg-rose-400/[0.08] text-rose-300/80"
                                  }`}
                                >
                                  {isKill ? (
                                    <Swords className="size-5" strokeWidth={1.7} />
                                  ) : (
                                    <Skull className="size-5" strokeWidth={1.7} />
                                  )}
                                </span>
                              )}

                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline gap-1.5">
                                  <span
                                    className={`truncate text-[14.5px] font-semibold leading-snug ${
                                      isSelected ? "text-ice" : "text-zinc-100"
                                    }`}
                                  >
                                    {combat.opponent_name}
                                  </span>
                                  {isSoloDuel(combat) && (
                                    <span className="shrink-0 text-[11px] font-medium text-slate-200">
                                      · 1v1
                                    </span>
                                  )}
                                </div>

                                <div className="tabular-nums mt-0.5 flex items-center gap-1.5 truncate text-[12px]">
                                  <span className={`shrink-0 font-semibold ${isKill ? "text-emerald-200" : "text-rose-200"}`}>
                                    {outcomeLabel(isKill)}
                                  </span>
                                  <span className="text-slate-200">·</span>
                                  <span
                                    title={combatTime.exactUtc}
                                    className="shrink-0 text-slate-200"
                                  >
                                    {combatTime.label}
                                  </span>
                                  {oppGuild && (
                                    <>
                                      <span className="text-slate-200">·</span>
                                      <span className="truncate text-slate-200">
                                        {oppGuild}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <div className="tabular-nums shrink-0 text-right">
                                <div className="text-[13.5px] font-semibold leading-tight text-white tabular-nums">
                                  {isKill ? "+" : "-"}
                                  {formatCompactFame(combat.fame)}
                                </div>
                                <div className="mt-0.5 text-[11.5px] font-medium text-zinc-100/90">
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
                  <div className="endurance-glass min-h-[clamp(480px,62vh,640px)] self-start overflow-hidden rounded-2xl">
                    {!activeCombat || !inspectorDetails ? (
                      <div className="flex items-center justify-center px-6 py-12 text-center text-[13.5px] text-slate-200">
                        {isEs
                          ? "Selecciona un combate para inspeccionar el equipamiento y el inventario."
                          : "Select a fight to inspect full loadouts and victim inventory."}
                      </div>
                    ) : (
                      <div key={activeCombat.event_id} className="endurance-duel endurance-swap">
                        <div className="flex items-center gap-2 border-b border-white/[0.08] px-5 py-4 text-xs text-slate-300">
                          <time title={inspectorDetails.timeInfo.exactUtc}>
                            {inspectorDetails.timeInfo.label}
                          </time>
                          {inspectorDetails.estSilver > 0 && (
                            <span className="ml-auto">
                              {isEs ? "Equipo perdido" : "Gear lost"}{" "}
                              <strong className="ml-1 text-zinc-100">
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
                          outcome={activeCombat.outcome}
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
          ) : null}
        </div>
      </div>

      {/* Profile Banner & Contact Links Editor Modal */}
      <ProfileBannerEditorModal
        heroRef={heroRef}
        open={bannerEditorOpen}
        language={language}
        prefs={editorPrefs}
        onSave={handleSaveShowcase}
        onClose={() => setBannerEditorOpen(false)}
      />
    </div>
  );
}
