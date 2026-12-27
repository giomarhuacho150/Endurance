import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  AtSign,
  ChevronDown,
  ChevronUp,
  Coins,
  Fish,
  Hammer,
  Image as ImageIcon,
  MessageCircle,
  Pencil,
  Pickaxe,
  RefreshCw,
  Search,
  Shield,
  Swords,
  Trophy,
  Tv,
  Users,
  X,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { PlayerAvatar } from "../components/PlayerAvatar";
import { ProfileBannerEditorModal } from "../components/ProfileBannerEditorModal";
import { InlineEmptyState } from "../components/ui";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import {
  formatCompactFame,
  formatCompactSilver,
  formatHumanChartDate,
  formatHumanTimestamp,
  formatSilver,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import {
  loadPlayerShowcase,
  preloadBannerGallery,
  resolveBannerUrl,
  savePlayerShowcase,
  type PlayerShowcasePrefs,
} from "../lib/profileShowcase";
import {
  subscribeListenerStatus,
  subscribeLiveSessionUpdates,
} from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import {
  computeTopWeapons,
  fallbackShortWeaponName,
  shortenWeaponName,
  weaponFamilyKey,
} from "../lib/weapons";
import type {
  AlbionServer,
  AppConfig,
  BattleScope,
  BattleSummaryItem,
  DailyFarmingPoint,
  EquipmentSlot,
  FarmingRange,
  FarmingSummary,
  KillboardEquipment,
  Language,
  PlayerCombatEntry,
  PlayerProfileSnapshot,
  VerifiedLocalPlayer,
} from "../types/pandora";

interface HomeViewProps {
  language: Language;
  config: AppConfig;
  activeServer: AlbionServer;
  playerSnapshot: PlayerProfileSnapshot | null;
  verifiedLocalPlayers: VerifiedLocalPlayer[];
  liveDetectedPlayerName: string | null;
  syncingPlayer: boolean;
  onSyncPlayer: (
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
    options?: { silentErrorToast?: boolean },
  ) => Promise<SyncPlayerResult>;
  onOpenAvatarPicker: () => void;
  onOpenBattles?: (opts?: { scope?: BattleScope; battleId?: number | null }) => void;
  onNotify: (msg: string) => void;
}

const FARMING_RANGES: readonly {
  id: FarmingRange;
  labelEs: string;
  labelEn: string;
}[] = [
  { id: "today", labelEs: "Hoy", labelEn: "Today" },
  { id: "7d", labelEs: "7D", labelEn: "7D" },
  { id: "30d", labelEs: "30D", labelEn: "30D" },
  { id: "total", labelEs: "Total", labelEn: "Total" },
];

function formatActiveDuration(totalMinutes: number, lang: Language): string {
  const mins = Math.max(0, Math.trunc(totalMinutes || 0));
  if (mins === 0) return "0m";
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours === 0) return `${rem}m`;
  if (rem === 0) return `${hours}h`;
  return lang === "es" ? `${hours}h ${rem}m` : `${hours}h ${rem}m`;
}

const INITIAL_PVP_VISIBLE = 10;
const PVP_PAGE_STEP = 10;

const GEAR_SLOTS: {
  key: keyof KillboardEquipment;
  labelEs: string;
  labelEn: string;
}[] = [
  { key: "MainHand", labelEs: "Arma", labelEn: "Weapon" },
  { key: "OffHand", labelEs: "Secundaria", labelEn: "Off-hand" },
  { key: "Head", labelEs: "Casco", labelEn: "Head" },
  { key: "Armor", labelEs: "Pecho", labelEn: "Armor" },
  { key: "Shoes", labelEs: "Botas", labelEn: "Shoes" },
  { key: "Cape", labelEs: "Capa", labelEn: "Cape" },
  { key: "Mount", labelEs: "Montura", labelEn: "Mount" },
];

const INLINE_SLOTS: (keyof KillboardEquipment)[] = [
  "MainHand",
  "OffHand",
  "Head",
  "Armor",
  "Shoes",
  "Cape",
];

function extractSlots(
  equipment: KillboardEquipment | undefined,
  keys: (keyof KillboardEquipment)[],
): EquipmentSlot[] {
  if (!equipment) return [];
  return keys
    .map((k) => equipment[k])
    .filter((s): s is EquipmentSlot => Boolean(s && s.Type));
}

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

function EquipmentStrip({
  title,
  equipment,
  itemPower,
  language,
}: {
  title: string;
  equipment: KillboardEquipment | undefined;
  itemPower: number;
  language: Language;
}) {
  const isEs = language === "es";
  const presentSlots = GEAR_SLOTS.filter((slot) =>
    Boolean(equipment?.[slot.key]?.Type),
  );

  return (
    <div className="space-y-2.5 px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-zinc-300">
          {title}
        </span>
        {itemPower > 0 && (
          <span className="tabular-nums text-[12px] font-semibold text-zinc-200">
            {formatSilver(itemPower, language)} IP
          </span>
        )}
      </div>
      {presentSlots.length === 0 ? (
        <div className="text-[12.5px] text-zinc-500">
          {isEs ? "Sin equipo registrado" : "No equipment recorded"}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {presentSlots.map(({ key, labelEs, labelEn }) => {
            const slot = equipment![key]!;
            const label = isEs ? labelEs : labelEn;
            return (
              <div
                key={`${key}-${slot.Type}`}
                title={label}
                className="flex flex-col items-center gap-1"
              >
                <AlbionItemIcon
                  itemId={slot.Type}
                  quality={slot.Quality || 1}
                  size={34}
                  alt={label}
                />
                <span className="text-[10.5px] text-zinc-500">{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function HomeView({
  language,
  config,
  activeServer,
  playerSnapshot,
  verifiedLocalPlayers,
  liveDetectedPlayerName,
  syncingPlayer,
  onSyncPlayer,
  onOpenAvatarPicker,
  onOpenBattles,
  onNotify,
}: HomeViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const displayName = playerSnapshot?.name ?? config.player_name ?? "";

  // Persistent personal farming progress (SQLite)
  const [farmingRange, setFarmingRange] = useState<FarmingRange>("7d");
  const [farmingSummary, setFarmingSummary] = useState<FarmingSummary | null>(
    null,
  );
  const [farmingOpenPref, setFarmingOpenPref] = useState<boolean | null>(null);
  const [hoveredFarmingDay, setHoveredFarmingDay] =
    useState<DailyFarmingPoint | null>(null);
  const [farmingRefreshNonce, setFarmingRefreshNonce] = useState(0);

  // Profile banner & optional contact links
  const [showcase, setShowcase] = useState<PlayerShowcasePrefs>(() =>
    loadPlayerShowcase(displayName),
  );
  const [bannerEditorOpen, setBannerEditorOpen] = useState(false);
  const [isLiveRunning, setIsLiveRunning] = useState(false);

  // Inline Character Switch
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nickInput, setNickInput] = useState(displayName);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // PvP history filters, pagination & row expansion
  const [pvpFilter, setPvpFilter] = useState<"all" | "kill" | "death">("all");
  const [pvpQuery, setPvpQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(INITIAL_PVP_VISIBLE);
  const [expandedCombatId, setExpandedCombatId] = useState<number | null>(null);

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});

  // Recent guild battles compact card
  const [guildBattles, setGuildBattles] = useState<BattleSummaryItem[]>([]);
  const [guildBattlesLoading, setGuildBattlesLoading] = useState(false);

  useEffect(() => {
    const gid = playerSnapshot?.guild_id ?? null;
    if (!gid) {
      setGuildBattles([]);
      setGuildBattlesLoading(false);
      return;
    }
    let active = true;
    setGuildBattlesLoading(true);
    api
      .fetchBattles(activeServer, "guild", gid, null)
      .then((res) => {
        if (active) setGuildBattles(res.battles.slice(0, 4));
      })
      .catch(() => {
        if (active) setGuildBattles([]);
      })
      .finally(() => {
        if (active) setGuildBattlesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeServer, playerSnapshot?.guild_id]);

  useEffect(() => {
    setNickInput(displayName);
    setSwitchError(null);
    setSyncError(null);
    setEditingIdentity(false);
    setVisibleCount(INITIAL_PVP_VISIBLE);
    setExpandedCombatId(null);
    setShowcase(loadPlayerShowcase(displayName));
  }, [displayName, activeServer]);

  useEffect(() => {
    setVisibleCount(INITIAL_PVP_VISIBLE);
  }, [pvpFilter, pvpQuery]);

  // Load persistent SQLite farming summary for active server + character + range
  useEffect(() => {
    const cleanName = displayName.trim();
    if (!cleanName) {
      setFarmingSummary(null);
      return;
    }
    let active = true;
    setHoveredFarmingDay(null);
    api
      .getFarmingSummary(activeServer, cleanName, farmingRange)
      .then((summary) => {
        if (active) setFarmingSummary(summary);
      })
      .catch(() => {
        if (active) setFarmingSummary(null);
      });
    return () => {
      active = false;
    };
  }, [activeServer, displayName, farmingRange, farmingRefreshNonce]);

  // Refresh farming summary softly when live UDP session updates arrive
  useEffect(() => {
    let active = true;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let unlistenSession = () => {};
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
      unlistenStatus = fn;
    });

    void subscribeLiveSessionUpdates(() => {
      if (!active) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (active) setFarmingRefreshNonce((n) => n + 1);
      }, 1_500);
    }).then((fn) => {
      unlistenSession = fn;
    });

    return () => {
      active = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      unlistenSession();
      unlistenStatus();
    };
  }, []);

  const combats = useMemo(
    () => playerSnapshot?.combats ?? [],
    [playerSnapshot],
  );

  const topWeapons = useMemo(() => computeTopWeapons(combats, 5), [combats]);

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

  const recentSummary = useMemo(() => {
    let kills = 0;
    let deaths = 0;
    let totalKillFame = 0;
    let totalKillGear = 0;
    let soloFights = 0;
    let soloKills = 0;
    let soloDeaths = 0;
    let ipSum = 0;
    let ipCount = 0;

    for (const c of combats) {
      const isSolo = isSoloDuel(c);
      if (c.outcome === "kill") {
        kills += 1;
        totalKillFame += Math.max(0, c.fame);
        totalKillGear += Math.max(0, c.estimated_gear_value ?? 0);
        if (isSolo) soloKills += 1;
      } else {
        deaths += 1;
        if (isSolo) soloDeaths += 1;
      }
      if (isSolo) {
        soloFights += 1;
      }
      if (c.player_item_power > 0) {
        ipSum += c.player_item_power;
        ipCount += 1;
      }
    }

    const total = kills + deaths;
    const winRate = total > 0 ? Math.round((kills / total) * 100) : null;
    const avgIp =
      ipCount > 0
        ? Math.round(ipSum / ipCount)
        : (playerSnapshot?.latest_item_power ?? 0);

    return {
      total,
      kills,
      deaths,
      winRate,
      totalKillFame,
      totalKillGear,
      soloFights,
      soloKills,
      soloDeaths,
      avgIp,
    };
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

  const displayedCombats = useMemo(
    () => filteredCombats.slice(0, visibleCount),
    [filteredCombats, visibleCount],
  );

  const remainingCombats = Math.max(
    0,
    filteredCombats.length - displayedCombats.length,
  );

  function handleSaveShowcase(next: PlayerShowcasePrefs) {
    setShowcase(next);
    const saved = savePlayerShowcase(displayName, next);
    if (!saved) {
      onNotify(
        isEs
          ? "La portada era demasiado grande para el almacenamiento local."
          : "Banner was too large for local storage.",
      );
      return;
    }
    onNotify(isEs ? "Portada actualizada." : "Profile banner updated.");
  }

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
      setSyncError(null);
    } else {
      setSwitchError(
        res.error ||
          (isEs
            ? `No encontramos ese personaje en ${serverLabel(activeServer, language)}.`
            : `We couldn't find that character on ${serverLabel(activeServer, language)}.`),
      );
    }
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
  const gatheringFame = lifetimeStats?.gathering_total ?? 0;
  const craftingFame = lifetimeStats?.crafting_total ?? 0;
  const fishingFame = lifetimeStats?.fishing_fame ?? 0;
  const farmingFame = lifetimeStats?.farming_fame ?? 0;
  const fishingFarmingTotal = fishingFame + farmingFame;

  const pveZoneSegments = useMemo(() => {
    const entries = [
      {
        key: "outlands",
        label: isEs ? "Zona Negra" : "Outlands",
        value: pveOutlands,
        barCls: "bg-[#D4B475]",
        dotCls: "bg-[#D4B475]",
      },
      {
        key: "avalon",
        label: "Avalon",
        value: pveAvalon,
        barCls: "bg-[#D4B475]/55",
        dotCls: "bg-[#D4B475]/55",
      },
      {
        key: "mists",
        label: isEs ? "Nieblas" : "Mists",
        value: pveMists,
        barCls: "bg-zinc-200",
        dotCls: "bg-zinc-200",
      },
      {
        key: "hellgate",
        label: "Hellgate",
        value: pveHellgate,
        barCls: "bg-zinc-400",
        dotCls: "bg-zinc-400",
      },
      {
        key: "corrupted",
        label: isEs ? "Corruptas" : "Corrupted",
        value: pveCorrupted,
        barCls: "bg-zinc-600",
        dotCls: "bg-zinc-600",
      },
    ];
    const total = entries.reduce((sum, e) => sum + Math.max(0, e.value), 0);
    return entries
      .filter((e) => e.value > 0)
      .map((e) => {
        const pct = total > 0 ? (e.value / total) * 100 : 0;
        const pctLabel =
          pct >= 1 ? `${Math.round(pct)}%` : pct > 0 ? "<1%" : "0%";
        return { ...e, pct, pctLabel };
      });
  }, [isEs, pveOutlands, pveAvalon, pveMists, pveHellgate, pveCorrupted]);

  const economyProfessionRows = useMemo(() => {
    const total = gatheringFame + craftingFame + fishingFarmingTotal;
    const rows = [
      {
        key: "gathering",
        label: isEs ? "Recolección" : "Gathering",
        value: gatheringFame,
        icon: Pickaxe,
        barCls: "bg-[#D4B475]/85",
        tooltip: `${isEs ? "Recolección" : "Gathering"}: ${formatSilver(gatheringFame, language)}`,
        subDetail: null as string | null,
      },
      {
        key: "crafting",
        label: isEs ? "Crafteo" : "Crafting",
        value: craftingFame,
        icon: Hammer,
        barCls: "bg-zinc-200/85",
        tooltip: `${isEs ? "Crafteo" : "Crafting"}: ${formatSilver(craftingFame, language)}`,
        subDetail: null as string | null,
      },
      {
        key: "fishing_farming",
        label: isEs ? "Pesca y Agricultura" : "Fishing & Farming",
        value: fishingFarmingTotal,
        icon: Fish,
        barCls: "bg-zinc-400/80",
        tooltip: `${isEs ? "Pesca" : "Fishing"}: ${formatSilver(fishingFame, language)}\n${isEs ? "Agricultura" : "Farming"}: ${formatSilver(farmingFame, language)}`,
        subDetail:
          fishingFarmingTotal > 0
            ? `${isEs ? "Pesca" : "Fishing"} ${formatCompactFame(fishingFame)} · ${isEs ? "Agricultura" : "Farming"} ${formatCompactFame(farmingFame)}`
            : null,
      },
    ];
    return rows.map((row) => {
      const pct = total > 0 ? (row.value / total) * 100 : 0;
      const pctLabel =
        pct >= 1 ? `${Math.round(pct)}%` : pct > 0 ? "<1%" : "0%";
      return { ...row, pct, pctLabel };
    });
  }, [
    isEs,
    language,
    gatheringFame,
    craftingFame,
    fishingFarmingTotal,
    fishingFame,
    farmingFame,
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
  ]);

  const guildName = playerSnapshot?.guild_name ?? null;
  const allianceName = playerSnapshot?.alliance_name ?? null;
  const guildFullDisplay = guildName
    ? allianceName
      ? `[${allianceName}] ${guildName}`
      : guildName
    : t.homeNoGuild;

  const recentKills = playerSnapshot?.recent_kills ?? recentSummary.kills;
  const recentDeaths = playerSnapshot?.recent_deaths ?? recentSummary.deaths;

  const avgIpDisplay =
    recentSummary.avgIp > 0 ? formatSilver(recentSummary.avgIp, language) : "—";

  const maxWeaponUses = topWeapons[0]?.uses ?? 1;
  const avatarSrc = resolvePlayerAvatar(config, displayName);
  const avatarFrame = resolvePlayerAvatarFrame(config, displayName);
  const bannerUrl = resolveBannerUrl(showcase);
  const hasContactLinks = Boolean(
    showcase.discord || showcase.twitch || showcase.social,
  );

  // Automatic App <-> Player verification status (strictly local passive UDP detection)
  const isLiveDetectedOnPc = useMemo(() => {
    const detected = liveDetectedPlayerName?.trim().toLowerCase();
    const current = displayName.trim().toLowerCase();
    return Boolean(detected && current && detected === current);
  }, [liveDetectedPlayerName, displayName]);

  const isLinkedOnThisPc = useMemo(() => {
    if (isLiveDetectedOnPc) return true;
    const current = displayName.trim().toLowerCase();
    if (!current) return false;
    return verifiedLocalPlayers.some(
      (p) =>
        p.server === activeServer &&
        p.player_name.trim().toLowerCase() === current,
    );
  }, [isLiveDetectedOnPc, verifiedLocalPlayers, activeServer, displayName]);

  const farmingBarPoints = useMemo(() => {
    const raw = farmingSummary?.daily_series ?? [];
    if (farmingRange === "total" && raw.length > 30) {
      return raw.slice(-30);
    }
    return raw;
  }, [farmingSummary, farmingRange]);

  const farmingBarMetric = useMemo(() => {
    const maxSilver = Math.max(
      0,
      ...farmingBarPoints.map((d) => d.estimated_silver),
    );
    if (maxSilver > 0) {
      return {
        mode: "silver" as const,
        max: maxSilver,
      };
    }
    const maxActivity = Math.max(
      0,
      ...farmingBarPoints.map(
        (d) => d.chests_total * 10 + d.active_minutes + d.items_looted,
      ),
    );
    return {
      mode: "activity" as const,
      max: maxActivity,
    };
  }, [farmingBarPoints]);

  const farmingHasActivity = Boolean(
    farmingSummary &&
      (farmingSummary.estimated_silver > 0 ||
        farmingSummary.active_minutes > 0 ||
        farmingSummary.dungeons_completed > 0 ||
        farmingSummary.chests_total > 0 ||
        farmingSummary.items_looted > 0),
  );

  return (
    <div className="space-y-6">
      {/* ====================================================================
          COMMANDING FULL-BLEED HERO PROFILE BANNER (fades seamlessly into #09090B)
         ==================================================================== */}
      <section className="group/hero wl-animate-fade relative -mx-5 -mt-5 min-h-[290px] overflow-hidden xl:-mx-7 xl:min-h-[330px]">
        <img
          src={bannerUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover object-center brightness-[0.95]"
        />

        {/* Gentle side framing while preserving ~55-65% artwork clarity across top/center */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(90deg, rgba(9,9,11,0.52) 0%, rgba(9,9,11,0.16) 28%, rgba(9,9,11,0.12) 68%, rgba(9,9,11,0.48) 100%)",
          }}
        />
        {/* Smooth bottom vignette fading into #09090B behind player identity & trophy stats */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(9,9,11,0.14) 0%, rgba(9,9,11,0.04) 38%, rgba(9,9,11,0.52) 68%, rgba(9,9,11,0.92) 89%, #09090B 100%)",
          }}
        />

        {/* Hero Content */}
        <div className="relative z-10 flex min-h-[290px] w-full flex-col justify-between gap-6 px-5 pt-5 pb-8 xl:min-h-[330px] xl:px-7">
          {/* Top-right quiet ghost banner chip & minimal icon-only refresh */}
          <div className="flex items-center justify-end gap-1.5">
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
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#09090B]/60 px-2.5 text-[11.5px] font-medium text-zinc-200 opacity-45 backdrop-blur-sm transition-all duration-150 group-hover/hero:opacity-100 hover:border-white/[0.2] hover:bg-[#161619]/85 hover:text-white hover:opacity-100 focus-visible:opacity-100"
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
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.1] bg-[#09090B]/60 text-zinc-200 opacity-65 backdrop-blur-sm transition-all duration-150 group-hover/hero:opacity-100 hover:border-white/[0.2] hover:bg-[#161619]/85 hover:text-white hover:opacity-100 focus-visible:opacity-100 disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {/* Main Identity Row + Dominant Unboxed Trophy Stats */}
          <div className="flex flex-col justify-between gap-8 xl:flex-row xl:items-end">
            {/* Left: Enlarged Official-Frame Avatar + Dominant Player Name + Guild */}
            <div className="flex min-w-0 items-center gap-5 sm:gap-6">
              <button
                type="button"
                onClick={onOpenAvatarPicker}
                title={isEs ? "Cambiar avatar y marco" : "Change avatar & frame"}
                className="group relative h-[116px] w-[116px] shrink-0 rounded-full bg-transparent transition-transform duration-200 hover:scale-[1.035] focus:outline-none xl:h-[132px] xl:w-[132px]"
              >
                <PlayerAvatar
                  src={avatarSrc}
                  playerName={displayName}
                  frame={avatarFrame}
                  className="h-full w-full"
                />
                <div className="absolute inset-3 flex items-center justify-center rounded-full bg-[#09090B]/65 opacity-0 transition-opacity group-hover:opacity-100">
                  <ImageIcon className="h-5 w-5 text-zinc-100" />
                </div>
              </button>

              <div className="min-w-0 space-y-2">
                {editingIdentity ? (
                  <div className="space-y-1.5">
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
                        className="wl-input w-52 rounded-md px-3 py-1.5 text-[14px] font-medium"
                      />
                      <button
                        type="submit"
                        disabled={syncingPlayer || !nickInput.trim()}
                        className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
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
                        className="wl-btn-secondary rounded-md p-1.5"
                        aria-label={isEs ? "Cancelar" : "Cancel"}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </form>
                    {switchError && (
                      <div className="flex items-center gap-1.5 text-[12px] text-[#D9535F]">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#D9535F]" />
                        <span>{switchError}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="font-display truncate text-3xl font-bold leading-none tracking-tight text-white drop-shadow-[0_2px_16px_rgba(0,0,0,0.85)] xl:text-4xl">
                      {displayName}
                    </h1>
                    <button
                      type="button"
                      onClick={() => {
                        setNickInput(displayName);
                        setSwitchError(null);
                        setEditingIdentity(true);
                      }}
                      title={t.homeChangePlayer}
                      className="rounded-md p-1.5 text-zinc-300/80 transition-colors hover:bg-white/[0.1] hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <span className="truncate text-[15px] font-medium tracking-tight text-zinc-200 drop-shadow-[0_1px_10px_rgba(0,0,0,0.85)]">
                    {guildFullDisplay}
                  </span>

                  {isLiveRunning && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52B788] drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#52B788] opacity-65" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-[#52B788]" />
                      </span>
                      <span>{isEs ? "En vivo" : "Live"}</span>
                    </span>
                  )}
                </div>

                {hasContactLinks && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[12px] text-zinc-300">
                    {showcase.discord && (
                      <button
                        type="button"
                        onClick={() => void handleCopyDiscord()}
                        title={isEs ? "Copiar Discord" : "Copy Discord"}
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#09090B]/70 px-2.5 py-0.5 text-zinc-200 transition-colors hover:border-white/[0.2] hover:text-white"
                      >
                        <MessageCircle className="h-3 w-3 text-zinc-400" />
                        <span>{showcase.discord}</span>
                      </button>
                    )}
                    {showcase.twitch && (
                      <button
                        type="button"
                        onClick={handleOpenTwitch}
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#09090B]/70 px-2.5 py-0.5 text-zinc-200 transition-colors hover:border-white/[0.2] hover:text-white"
                      >
                        <Tv className="h-3 w-3 text-zinc-400" />
                        <span>{showcase.twitch}</span>
                      </button>
                    )}
                    {showcase.social && (
                      <button
                        type="button"
                        onClick={() => void handleSocialAction()}
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#09090B]/70 px-2.5 py-0.5 text-zinc-200 transition-colors hover:border-white/[0.2] hover:text-white"
                      >
                        <AtSign className="h-3 w-3 text-zinc-400" />
                        <span>{showcase.social}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Dominant Unboxed Trophy Stats (Fama PvP, Fama PvE, IP Medio, Ratio) */}
            <div className="grid shrink-0 grid-cols-2 gap-x-8 gap-y-5 sm:flex sm:flex-wrap sm:items-end sm:gap-0">
              <div
                title={formatSilver(killFame, language)}
                className="sm:pr-7 xl:pr-10"
              >
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {t.homePvpFame}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-[#D4B475] drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[40px]">
                  {formatCompactFame(killFame)}
                </div>
              </div>

              <div
                title={pveTooltip}
                className="sm:border-l sm:border-white/[0.14] sm:px-7 xl:px-10"
              >
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {t.homePveFame}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[40px]">
                  {formatCompactFame(pveFame)}
                </div>
              </div>

              <div className="sm:border-l sm:border-white/[0.14] sm:px-7 xl:px-10">
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {isEs ? "IP Medio" : "Avg IP"}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[40px]">
                  {avgIpDisplay}
                </div>
              </div>

              <div className="sm:border-l sm:border-white/[0.14] sm:pl-7 xl:pl-10">
                <div className="text-[12.5px] font-medium text-zinc-300/90 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
                  {isEs ? "Ratio" : "Ratio"}
                </div>
                <div className="font-display tabular-nums mt-1.5 text-3xl font-bold leading-none tracking-[-0.025em] text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.85)] xl:text-[40px]">
                  {fameRatio.toFixed(2)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ====================================================================
          VISUAL PROGRESSION STRIP — TRAYECTORIA EN ALBION
         ==================================================================== */}
      <section className="wl-animate-card border-y border-white/[0.08] py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2.5">
            <h2 className="font-display text-[15px] font-semibold tracking-[-0.02em] text-zinc-100">
              {isEs ? "Trayectoria en Albion" : "Albion progression"}
            </h2>
            <span className="text-[12px] text-zinc-500">
              {isEs ? "Progreso histórico total" : "All-time lifetime fame"}
            </span>
          </div>
          {playerSnapshot && (
            <span className="tabular-nums text-[12.5px] text-zinc-500">
              {isEs ? "Fama total" : "Total fame"}{" "}
              <strong className="font-display ml-1 font-semibold text-[#D4B475]">
                {formatCompactFame(
                  killFame +
                    pveFame +
                    gatheringFame +
                    craftingFame +
                    fishingFarmingTotal,
                )}
              </strong>
            </span>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          {/* LEFT — Distribución PvE por zona */}
          <div title={pveTooltip} className="flex flex-col justify-between">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[12.5px] font-medium text-zinc-400">
                {isEs ? "Distribución PvE por zona" : "PvE distribution by zone"}
              </h3>
              {pveFame > 0 && (
                <span className="tabular-nums text-[12px] font-medium text-zinc-500">
                  {formatCompactFame(pveFame)} {isEs ? "PvE" : "PvE"}
                </span>
              )}
            </div>

            {pveZoneSegments.length > 0 ? (
              <div className="mt-3.5 space-y-4">
                <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-white/[0.06]">
                  {pveZoneSegments.map((zone) => (
                    <div
                      key={zone.key}
                      title={`${zone.label}: ${formatSilver(zone.value, language)} (${zone.pctLabel})`}
                      style={{ width: `${zone.pct}%` }}
                      className={`wl-animate-bar wl-bar-smooth h-full min-w-[3px] first:rounded-l-full last:rounded-r-full ${zone.barCls}`}
                    />
                  ))}
                </div>

                <div className="flex flex-wrap items-start gap-x-7 gap-y-3">
                  {pveZoneSegments.map((zone) => (
                    <div
                      key={zone.key}
                      title={`${zone.label}: ${formatSilver(zone.value, language)} (${zone.pctLabel})`}
                      className="min-w-[84px]"
                    >
                      <div className="flex items-center gap-1.5 text-[12px] text-zinc-400">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${zone.dotCls}`}
                        />
                        <span>{zone.label}</span>
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="font-display tabular-nums text-[16px] font-semibold leading-none tracking-[-0.02em] text-zinc-100">
                          {formatCompactFame(zone.value)}
                        </span>
                        <span className="tabular-nums text-[11.5px] font-medium text-zinc-500">
                          {zone.pctLabel}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mt-3.5 space-y-3">
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]" />
                <div className="text-[12.5px] text-zinc-500">
                  {isEs
                    ? "Sin fama PvE registrada por zona"
                    : "No zone PvE fame recorded"}
                </div>
              </div>
            )}
          </div>

          {/* RIGHT — Economía y oficios */}
          <div className="border-t border-white/[0.08] pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[12.5px] font-medium text-zinc-400">
                {isEs ? "Economía y oficios" : "Economy & professions"}
              </h3>
              {gatheringFame + craftingFame + fishingFarmingTotal > 0 && (
                <span className="tabular-nums text-[12px] font-medium text-zinc-500">
                  {formatCompactFame(
                    gatheringFame + craftingFame + fishingFarmingTotal,
                  )}
                </span>
              )}
            </div>

            <div className="mt-3.5 space-y-3.5">
              {economyProfessionRows.map((row) => {
                const Icon = row.icon;
                return (
                  <div key={row.key} title={row.tooltip} className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        <span className="truncate text-[13px] font-medium text-zinc-300">
                          {row.label}
                        </span>
                        {row.subDetail && (
                          <span className="tabular-nums hidden truncate text-[11px] text-zinc-500 xl:inline">
                            · {row.subDetail}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-baseline gap-2">
                        <span className="font-display tabular-nums text-lg font-semibold leading-none tracking-[-0.02em] text-zinc-100">
                          {formatCompactFame(row.value)}
                        </span>
                        <span className="tabular-nums w-8 text-right text-[11.5px] font-medium text-zinc-500">
                          {row.pctLabel}
                        </span>
                      </div>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      {row.value > 0 && (
                        <div
                          className={`wl-animate-bar wl-bar-smooth h-full rounded-full ${row.barCls}`}
                          style={{ width: `${Math.max(2, row.pct)}%` }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {syncError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D9535F]/28 bg-[#D9535F]/10 px-4 py-2.5 text-[13px] text-zinc-200"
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

      {/* ====================================================================
          WIDE 2-COLUMN DESKTOP LAYOUT (Fluid PvP History | Crisp 360-400px Right Rail)
         ==================================================================== */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_350px] xl:grid-cols-[minmax(0,1fr)_400px]">
        {/* LEFT MAIN COLUMN: Historial PvP */}
        <section className="wl-animate-card min-w-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3 sm:px-5">
            <h2 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {t.navPvpHistory}
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5">
                {(
                  [
                    ["all", `${t.combatsAll} (${combats.length})`],
                    ["kill", `${t.combatsKills} (${recentKills})`],
                    ["death", `${t.combatsDeaths} (${recentDeaths})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPvpFilter(key)}
                    className={`tabular-nums rounded px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      pvpFilter === key
                        ? key === "kill"
                          ? "bg-[#52B788]/15 text-[#52B788]"
                          : key === "death"
                            ? "bg-[#D9535F]/15 text-[#D9535F]"
                            : "bg-zinc-100 font-semibold text-zinc-950"
                        : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-48 sm:w-52">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
                <input
                  value={pvpQuery}
                  onChange={(e) => setPvpQuery(e.target.value)}
                  placeholder={
                    isEs
                      ? "Rival, gremio o alianza..."
                      : "Opponent, guild or alliance..."
                  }
                  className="wl-input w-full rounded-md py-1.5 pr-2.5 pl-8 text-[12.5px]"
                />
              </div>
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
                    className="wl-btn-secondary rounded-md px-3 py-1 text-[12px]"
                  >
                    {isEs ? "Limpiar filtro" : "Clear filter"}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="divide-y divide-white/[0.06]">
                {displayedCombats.map((combat: PlayerCombatEntry) => {
                  const isKill = combat.outcome === "kill";
                  const isExpanded = expandedCombatId === combat.event_id;
                  const estGear = Math.max(0, combat.estimated_gear_value ?? 0);

                  const previewEquipment =
                    isKill &&
                    extractSlots(combat.opponent_equipment, INLINE_SLOTS)
                      .length > 0
                      ? combat.opponent_equipment
                      : combat.player_equipment;
                  const inlineGear = extractSlots(
                    previewEquipment,
                    INLINE_SLOTS,
                  );

                  const guildAllianceText = combat.opponent_guild
                    ? combat.opponent_alliance
                      ? `[${combat.opponent_alliance}] ${combat.opponent_guild}`
                      : combat.opponent_guild
                    : combat.opponent_alliance
                      ? `[${combat.opponent_alliance}]`
                      : null;

                  const playerWeaponName = friendlyWeaponLabel(
                    combat.player_weapon,
                    language,
                  );
                  const combatTime = formatHumanTimestamp(
                    combat.timestamp,
                    language,
                  );

                  return (
                    <div key={combat.event_id}>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCombatId(
                            isExpanded ? null : combat.event_id,
                          )
                        }
                        className="flex w-full flex-wrap items-center justify-between gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.03] sm:px-5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3.5">
                          <div className="shrink-0">
                            <AlbionItemIcon
                              itemId={combat.player_weapon ?? ""}
                              quality={combat.player_weapon_quality}
                              size={36}
                              alt={playerWeaponName}
                              className="!h-9 !w-9"
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                                  isKill
                                    ? "border-[#52B788]/28 bg-[#52B788]/10 text-[#52B788]"
                                    : "border-[#D9535F]/28 bg-[#D9535F]/10 text-[#D9535F]"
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
                              <span className="truncate text-[13.5px] font-semibold text-zinc-100">
                                {combat.opponent_name}
                              </span>
                              {guildAllianceText && (
                                <span className="truncate text-[12px] text-zinc-400">
                                  {guildAllianceText}
                                </span>
                              )}
                              {isSoloDuel(combat) && (
                                <span className="rounded border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-zinc-300">
                                  1v1
                                </span>
                              )}
                            </div>

                            <div className="tabular-nums mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
                              <span title={combatTime.exactUtc}>
                                {combatTime.label}
                              </span>
                              <span>·</span>
                              <span className="inline-flex items-center gap-1">
                                <Users className="h-3 w-3" />
                                {combat.participants_count}
                              </span>
                              <span>·</span>
                              <span>
                                <strong className="font-medium text-zinc-300">
                                  {combat.player_item_power}
                                </strong>{" "}
                                vs {combat.opponent_item_power} IP
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Inline Gear Strip + Estimated Silver Value + Fame */}
                        <div className="flex items-center gap-3.5">
                          {inlineGear.length > 0 && (
                            <div className="hidden items-center gap-1 lg:flex">
                              {inlineGear.map((slot, idx) => (
                                <AlbionItemIcon
                                  key={`${combat.event_id}-${idx}-${slot.Type}`}
                                  itemId={slot.Type}
                                  quality={slot.Quality || 1}
                                  size={26}
                                  alt={isEs ? "Equipo" : "Gear"}
                                />
                              ))}
                            </div>
                          )}

                          <div
                            title={
                              estGear > 0
                                ? `${formatSilver(estGear, language)} ${isEs ? "plata" : "silver"}`
                                : undefined
                            }
                            className="tabular-nums w-20 text-right"
                          >
                            <div className="inline-flex items-center justify-end gap-1 text-[12.5px] font-semibold text-[#D4B475]">
                              <Coins className="h-3 w-3 shrink-0 text-[#D4B475]/80" />
                              <span>
                                {estGear > 0
                                  ? `~${formatCompactSilver(estGear, language)}`
                                  : "—"}
                              </span>
                            </div>
                          </div>

                          <div className="tabular-nums w-16 text-right">
                            <div
                              className={`text-[13px] font-semibold ${
                                isKill ? "text-[#52B788]" : "text-[#D9535F]"
                              }`}
                            >
                              {isKill ? "+" : "-"}
                              {formatCompactFame(combat.fame)}
                            </div>
                          </div>

                          <span className="text-zinc-500">
                            {isExpanded ? (
                              <ChevronUp className="h-4 w-4" />
                            ) : (
                              <ChevronDown className="h-4 w-4" />
                            )}
                          </span>
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="grid grid-cols-1 divide-y divide-white/[0.06] border-t border-white/[0.06] bg-[#0D0D10] md:grid-cols-2 md:divide-x md:divide-y-0">
                          <EquipmentStrip
                            title={
                              isEs
                                ? `Tu equipo (${displayName})`
                                : `Your gear (${displayName})`
                            }
                            equipment={combat.player_equipment}
                            itemPower={combat.player_item_power}
                            language={language}
                          />
                          <EquipmentStrip
                            title={
                              isEs
                                ? `Equipo rival (${combat.opponent_name})`
                                : `Opponent gear (${combat.opponent_name})`
                            }
                            equipment={combat.opponent_equipment}
                            itemPower={combat.opponent_item_power}
                            language={language}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {remainingCombats > 0 && (
                <div className="border-t border-white/[0.08] px-4 py-3 text-center">
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleCount((prev) => prev + PVP_PAGE_STEP)
                    }
                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-4 py-1.5 text-[12.5px]"
                  >
                    <span>{isEs ? "Cargar más" : "Load more"}</span>
                    <span className="tabular-nums text-zinc-400">
                      ({remainingCombats})
                    </span>
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        {/* RIGHT RAIL: Armas más usadas, Batallas del gremio y Sesiones locales */}
        <div className="min-w-0 space-y-5">
          {/* Card 1: Armas más usadas */}
          <section className="wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
              <h2 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                {t.homeTopWeaponsTitle}
              </h2>
            </div>

            {topWeapons.length === 0 ? (
              <InlineEmptyState
                message={isEs ? "Sin combates recientes." : "No recent combats."}
              />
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

                  return (
                    <div
                      key={weapon.familyKey}
                      className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.025]"
                    >
                      <span
                        className={`tabular-nums w-4 shrink-0 text-center text-[12px] font-semibold ${
                          idx === 0 ? "text-zinc-100" : "text-zinc-500"
                        }`}
                      >
                        {idx + 1}
                      </span>

                      <AlbionItemIcon
                        itemId={weapon.sampleItemId}
                        quality={weapon.quality}
                        size={36}
                        alt={shortName}
                      />

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-medium text-zinc-100">
                            {shortName}
                          </span>

                          <div className="tabular-nums flex shrink-0 items-center gap-2.5 text-[11.5px] font-semibold">
                            <span className="inline-flex items-center gap-1 text-zinc-400">
                              <Swords className="h-3 w-3 text-zinc-500" />
                              {weapon.uses}
                            </span>
                            <span className="inline-flex items-center gap-1 text-zinc-200">
                              <Trophy className="h-3 w-3 text-zinc-500" />
                              {weapon.winRate}%
                            </span>
                          </div>
                        </div>

                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                          <div
                            className="wl-animate-bar wl-bar-smooth flex h-full overflow-hidden rounded-full"
                            style={{ width: `${usagePct}%` }}
                          >
                            {weapon.winRate > 0 && (
                              <div
                                className="h-full bg-zinc-200"
                                style={{ width: `${weapon.winRate}%` }}
                              />
                            )}
                            {weapon.winRate < 100 && (
                              <div
                                className="h-full bg-white/[0.14]"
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
          </section>

          {/* Card 2: Últimas batallas del gremio */}
          <section className="wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
              <div className="flex items-center gap-2">
                <Shield className="h-3.5 w-3.5 text-zinc-400" />
                <h2 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                  {isEs
                    ? "Últimas batallas del gremio"
                    : "Recent guild battles"}
                </h2>
              </div>

              {onOpenBattles && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenBattles({
                      scope: playerSnapshot?.guild_id ? "guild" : "zvz",
                    })
                  }
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-zinc-400 transition-colors hover:text-zinc-100"
                >
                  <span>{isEs ? "Ver todas" : "View all"}</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>

            {!playerSnapshot?.guild_id ? (
              <InlineEmptyState
                message={
                  isEs
                    ? "Sin gremio activo. Explora los ZvZ del servidor en Batallas."
                    : "No active guild. Explore server ZvZ fights in Battles."
                }
                action={
                  onOpenBattles ? (
                    <button
                      type="button"
                      onClick={() => onOpenBattles({ scope: "zvz" })}
                      className="wl-btn-secondary rounded-md px-2.5 py-1 text-[11.5px]"
                    >
                      {isEs ? "Ver ZvZ" : "Browse ZvZ"}
                    </button>
                  ) : undefined
                }
              />
            ) : guildBattlesLoading && guildBattles.length === 0 ? (
              <div className="space-y-2 p-3.5">
                {Array.from({ length: 3 }, (_, i) => (
                  <div
                    key={`gbsk-${i}`}
                    className="h-12 animate-pulse rounded-md bg-[#161619]"
                  />
                ))}
              </div>
            ) : guildBattles.length === 0 ? (
              <InlineEmptyState
                message={
                  isEs
                    ? "Sin batallas recientes registradas para tu gremio."
                    : "No recent battles recorded for your guild."
                }
              />
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {guildBattles.map((battle) => {
                  const timeInfo = formatHumanTimestamp(
                    battle.start_time,
                    language,
                  );
                  return (
                    <button
                      key={battle.id}
                      type="button"
                      onClick={() =>
                        onOpenBattles?.({
                          scope: "guild",
                          battleId: battle.id,
                        })
                      }
                      className="flex w-full flex-col gap-1 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-zinc-100">
                          {battle.matchup_label}
                        </span>
                        <span
                          title={timeInfo.exactUtc}
                          className="tabular-nums shrink-0 text-[11px] text-zinc-500"
                        >
                          {timeInfo.label}
                        </span>
                      </div>
                      <div className="tabular-nums flex items-center gap-3 text-[11.5px] text-zinc-400">
                        <span className="inline-flex items-center gap-1 text-zinc-300">
                          <Users className="h-3 w-3 text-zinc-500" />
                          {battle.total_players}
                        </span>
                        <span>
                          {battle.total_kills} {isEs ? "bajas" : "kills"}
                        </span>
                        <span className="font-semibold text-[#D4B475]">
                          {formatCompactFame(battle.total_fame)}{" "}
                          {isEs ? "fama" : "fame"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Card 3: Subordinated Compact Local CombatLoot Farming Card (Hoy / 7D / 30D / Total) */}
          <section className="wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]">
            <button
              type="button"
              onClick={() =>
                setFarmingOpenPref((prev) => !(prev ?? farmingHasActivity))
              }
              aria-expanded={farmingOpenPref ?? farmingHasActivity}
              className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-white/[0.02]"
            >
              <div className="min-w-0">
                <h2 className="text-[13.5px] font-semibold tracking-tight text-zinc-200">
                  {isEs ? "Sesiones locales (CombatLoot)" : "Local sessions (CombatLoot)"}
                </h2>
                {!(farmingOpenPref ?? farmingHasActivity) && (
                  <p className="mt-0.5 truncate text-[11.5px] text-zinc-500">
                    {farmingHasActivity
                      ? isEs
                        ? "Pulsa para ver el resumen de farmeo local."
                        : "Click to view local farming summary."
                      : isEs
                        ? "Se registra automáticamente al farmear en este PC."
                        : "Automatically tracked while farming on this PC."}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {farmingHasActivity && !(farmingOpenPref ?? farmingHasActivity) && (
                  <span className="tabular-nums text-[12px] font-semibold text-[#D4B475]">
                    {formatCompactSilver(
                      farmingSummary?.estimated_silver ?? 0,
                      language,
                    )}
                  </span>
                )}
                {(farmingOpenPref ?? farmingHasActivity) ? (
                  <ChevronUp className="h-4 w-4 text-zinc-500" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-zinc-500" />
                )}
              </div>
            </button>

            {(farmingOpenPref ?? farmingHasActivity) && (
              <div className="space-y-3 border-t border-white/[0.07] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-zinc-500">
                    {isEs ? "Período local" : "Local range"}
                  </span>
                  <div
                    role="tablist"
                    aria-label={isEs ? "Período de actividad" : "Activity range"}
                    className="flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5"
                  >
                    {FARMING_RANGES.map((opt) => {
                      const active = farmingRange === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setFarmingRange(opt.id)}
                          className={`tabular-nums rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                            active
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {isEs ? opt.labelEs : opt.labelEn}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {!farmingHasActivity ? (
                  <p className="rounded-md border border-white/[0.06] bg-[#0D0D10] px-3 py-2.5 text-[12px] leading-relaxed text-zinc-500">
                    {isLinkedOnThisPc
                      ? isEs
                        ? "Sin sesiones guardadas en este rango. Tu farmeo de CombatLoot aparecerá aquí automáticamente."
                        : "No sessions saved in this range. Your CombatLoot farming will appear here automatically."
                      : isEs
                        ? "Los registros de farmeo se guardan solo en este PC mientras juegas con tu personaje."
                        : "Farming logs are stored locally on this PC while playing your character."}
                  </p>
                ) : (
                  <>
                    {/* Compact 3-Metric Row */}
                    <div className="grid grid-cols-3 divide-x divide-white/[0.07] overflow-hidden rounded-lg border border-white/[0.07] bg-[#161619]">
                      <div
                        title={formatSilver(
                          farmingSummary?.estimated_silver ?? 0,
                          language,
                        )}
                        className="px-3 py-2.5"
                      >
                        <div className="text-[10.5px] text-zinc-400">
                          {isEs ? "Plata" : "Silver"}
                        </div>
                        <div className="font-display tabular-nums mt-0.5 truncate text-[15px] font-bold text-[#D4B475]">
                          {formatCompactSilver(
                            farmingSummary?.estimated_silver ?? 0,
                            language,
                          )}
                        </div>
                      </div>
                      <div className="px-3 py-2.5">
                        <div className="text-[10.5px] text-zinc-400">
                          {isEs ? "Cofres" : "Chests"}
                        </div>
                        <div className="font-display tabular-nums mt-0.5 text-[15px] font-bold text-zinc-100">
                          {farmingSummary?.chests_total ?? 0}
                        </div>
                      </div>
                      <div className="px-3 py-2.5">
                        <div className="text-[10.5px] text-zinc-400">
                          {isEs ? "Tiempo" : "Time"}
                        </div>
                        <div className="font-display tabular-nums mt-0.5 text-[15px] font-bold text-zinc-100">
                          {formatActiveDuration(
                            farmingSummary?.active_minutes ?? 0,
                            language,
                          )}
                        </div>
                      </div>
                    </div>

                    {farmingSummary?.best_drop && (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#0D0D10] px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <AlbionItemIcon
                            itemId={farmingSummary.best_drop.item_id}
                            size={24}
                            alt={
                              isEs
                                ? farmingSummary.best_drop.name_es
                                : farmingSummary.best_drop.name_en
                            }
                          />
                          <span className="truncate text-[11.5px] text-zinc-300">
                            {isEs
                              ? farmingSummary.best_drop.name_es
                              : farmingSummary.best_drop.name_en}
                          </span>
                        </div>
                        <span className="tabular-nums shrink-0 text-[12px] font-semibold text-[#D4B475]">
                          {formatCompactSilver(
                            farmingSummary.best_drop.estimated_silver,
                            language,
                          )}
                        </span>
                      </div>
                    )}

                    {/* Minimal Daily Bar Strip */}
                    {farmingBarPoints.length > 0 && farmingBarMetric.max > 0 && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-zinc-500">
                            {hoveredFarmingDay
                              ? formatHumanChartDate(
                                  hoveredFarmingDay.date_utc,
                                  language,
                                  "tooltip",
                                )
                              : isEs
                                ? "Evolución diaria"
                                : "Daily breakdown"}
                          </span>
                          {hoveredFarmingDay && (
                            <span className="tabular-nums text-[#D4B475]">
                              {formatCompactSilver(
                                hoveredFarmingDay.estimated_silver,
                                language,
                              )}
                            </span>
                          )}
                        </div>

                        <div
                          className="flex h-11 items-end gap-1 rounded-md border border-white/[0.05] bg-[#0D0D10] px-2 py-1.5"
                          onMouseLeave={() => setHoveredFarmingDay(null)}
                        >
                          {farmingBarPoints.map((pt) => {
                            const rawVal =
                              farmingBarMetric.mode === "silver"
                                ? pt.estimated_silver
                                : pt.chests_total * 10 +
                                  pt.active_minutes +
                                  pt.items_looted;
                            const pct =
                              rawVal > 0
                                ? Math.max(
                                    14,
                                    Math.round(
                                      (rawVal / farmingBarMetric.max) * 100,
                                    ),
                                  )
                                : 5;
                            const isHovered =
                              hoveredFarmingDay?.date_utc === pt.date_utc;

                            return (
                              <button
                                key={pt.date_utc}
                                type="button"
                                onMouseEnter={() => setHoveredFarmingDay(pt)}
                                onFocus={() => setHoveredFarmingDay(pt)}
                                aria-label={`${pt.date_utc}: ${formatSilver(pt.estimated_silver, language)}`}
                                className="group flex h-full flex-1 items-end focus:outline-none"
                              >
                                <span
                                  style={{ height: `${pct}%` }}
                                  className={`block w-full rounded-t-[2px] transition-all duration-150 ${
                                    rawVal > 0
                                      ? isHovered
                                        ? "bg-[#D4B475]"
                                        : "bg-[#D4B475]/65 group-hover:bg-[#D4B475]"
                                      : isHovered
                                        ? "bg-white/[0.16]"
                                        : "bg-white/[0.06]"
                                  }`}
                                />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Profile Banner & Contact Links Editor Modal */}
      <ProfileBannerEditorModal
        open={bannerEditorOpen}
        language={language}
        prefs={showcase}
        onSave={handleSaveShowcase}
        onClose={() => setBannerEditorOpen(false)}
      />
    </div>
  );
}
