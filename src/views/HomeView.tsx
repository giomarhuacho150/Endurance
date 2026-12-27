import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  AlertCircle,
  AtSign,
  Backpack,
  Coins,
  Compass,
  Crown,
  Fish,
  Flame,
  Hammer,
  Image as ImageIcon,
  MessageCircle,
  Pencil,
  Pickaxe,
  RefreshCw,
  Search,
  Skull,
  Sparkles,
  Sprout,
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
import { InlineEmptyState, SubTabBar } from "../components/ui";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import {
  formatCompactFame,
  formatCompactSilver,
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
import { subscribeListenerStatus } from "../lib/session";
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
  EquipmentSlot,
  KillboardEquipment,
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

type HomeSubTab = "summary" | "progression";

const GLASS_PANEL =
  "rounded-xl border border-white/[0.08] bg-[#111113]/84 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_12px_32px_rgba(0,0,0,0.44)]";

const PVE_ZONE_ICONS: Record<
  string,
  { itemId: string; fallbackIcon: ComponentType<{ className?: string }> }
> = {
  outlands: { itemId: "T8_CAPEITEM_UNDEAD", fallbackIcon: Skull },
  royal_other: { itemId: "T8_CAPEITEM_FW_MARTLOCK", fallbackIcon: Crown },
  avalon: { itemId: "T8_SHARD_AVALONIAN", fallbackIcon: Sparkles },
  mists: { itemId: "T8_CAPEITEM_FW_BRECILIEN", fallbackIcon: Compass },
  corrupted: { itemId: "T8_OFF_DEMONSKULL_HELL", fallbackIcon: Flame },
  hellgate: { itemId: "T8_CAPEITEM_DEMON", fallbackIcon: Swords },
};

const PROFESSION_ICONS: Record<
  string,
  { itemId: string; fallbackIcon: ComponentType<{ className?: string }> }
> = {
  gathering: { itemId: "T8_2H_TOOL_PICK", fallbackIcon: Pickaxe },
  crafting: { itemId: "T8_JOURNAL_WARRIOR_EMPTY", fallbackIcon: Hammer },
  fishing: { itemId: "T8_2H_TOOL_FISHINGROD", fallbackIcon: Fish },
  farming: { itemId: "T8_PUMPKIN", fallbackIcon: Sprout },
};

const FULL_LOADOUT_SLOTS: readonly {
  key: keyof KillboardEquipment;
  labelEs: string;
  labelEn: string;
}[] = [
  { key: "Head", labelEs: "Casco", labelEn: "Head" },
  { key: "Armor", labelEs: "Pecho", labelEn: "Armor" },
  { key: "Shoes", labelEs: "Botas", labelEn: "Shoes" },
  { key: "MainHand", labelEs: "Arma", labelEn: "Main" },
  { key: "OffHand", labelEs: "Sec.", labelEn: "Off-hand" },
  { key: "Cape", labelEs: "Capa", labelEn: "Cape" },
  { key: "Mount", labelEs: "Montura", labelEn: "Mount" },
  { key: "Bag", labelEs: "Bolsa", labelEn: "Bag" },
  { key: "Food", labelEs: "Comida", labelEn: "Food" },
  { key: "Potion", labelEs: "Poción", labelEn: "Potion" },
];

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

function formatGuildAlliance(
  guild: string | null | undefined,
  alliance: string | null | undefined,
): string | null {
  const g = guild?.trim() ?? "";
  const a = alliance?.trim() ?? "";
  if (g && a) return `[${a}] ${g}`;
  if (g) return g;
  if (a) return `[${a}]`;
  return null;
}

function LoadoutPanel({
  roleLabel,
  playerName,
  guildDisplay,
  equipment,
  itemPower,
  outcomeTone,
  isSelf,
  language,
}: {
  roleLabel: string;
  playerName: string;
  guildDisplay: string | null;
  equipment: KillboardEquipment | undefined;
  itemPower: number;
  outcomeTone: "killer" | "victim";
  isSelf: boolean;
  language: Language;
}) {
  const isEs = language === "es";
  const anySlotPresent = FULL_LOADOUT_SLOTS.some((s) =>
    Boolean(equipment?.[s.key]?.Type),
  );

  return (
    <div className="space-y-3.5 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div
            className={`text-[12px] font-semibold leading-none tracking-tight ${
              outcomeTone === "killer" ? "text-[#52B788]" : "text-[#D9535F]"
            }`}
          >
            {roleLabel}
          </div>
          <div
            className={`font-display mt-1 truncate text-[17px] font-bold leading-snug tracking-[-0.02em] ${
              isSelf ? "text-white" : "text-zinc-100"
            }`}
          >
            {playerName}
          </div>
          {guildDisplay && (
            <div className="mt-0.5 truncate text-[12.5px] text-zinc-400">
              {guildDisplay}
            </div>
          )}
        </div>

        {itemPower > 0 && (
          <div className="shrink-0 text-right">
            <div className="font-display tabular-nums text-[16px] font-bold leading-none text-zinc-100">
              {formatSilver(itemPower, language)}
            </div>
            <div className="mt-1 text-[11px] font-medium text-zinc-500">
              IP
            </div>
          </div>
        )}
      </div>

      {!anySlotPresent ? (
        <div className="rounded-lg border border-white/[0.06] bg-[#0D0D10]/70 px-4 py-5 text-center text-[12.5px] text-zinc-500">
          {isEs ? "Sin equipo registrado" : "No equipment recorded"}
        </div>
      ) : (
        <div className="grid grid-cols-5 gap-2.5">
          {FULL_LOADOUT_SLOTS.map(({ key, labelEs, labelEn }) => {
            const slot: EquipmentSlot | null | undefined = equipment?.[key];
            const label = isEs ? labelEs : labelEn;
            const hasItem = Boolean(slot?.Type);
            const showCount = hasItem && (slot?.Count ?? 1) > 1;

            return (
              <div
                key={key}
                title={
                  hasItem
                    ? `${label}${showCount ? ` (×${slot!.Count})` : ""}`
                    : `${label}: ${isEs ? "Vacío" : "Empty"}`
                }
                className="flex flex-col items-center gap-1.5"
              >
                <div className="relative flex h-[54px] w-[54px] items-center justify-center rounded-lg border border-white/[0.07] bg-[#0D0D10]/85">
                  {hasItem ? (
                    <>
                      <AlbionItemIcon
                        itemId={slot!.Type}
                        quality={slot!.Quality || 1}
                        size={50}
                        alt={label}
                        className="!h-[50px] !w-[50px] !border-0 !bg-transparent"
                      />
                      {showCount && (
                        <span className="tabular-nums absolute right-0.5 bottom-0.5 rounded border border-white/[0.16] bg-[#09090B]/92 px-1 py-0.5 text-[9.5px] font-bold leading-none text-zinc-100">
                          x{slot!.Count}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-[10px] font-medium text-zinc-700">
                      —
                    </span>
                  )}
                </div>
                <span className="max-w-full truncate text-[10.5px] text-zinc-500">
                  {label}
                </span>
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
  syncingPlayer,
  onSyncPlayer,
  onOpenAvatarPicker,
  onNotify,
}: HomeViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const displayName = playerSnapshot?.name ?? config.player_name ?? "";
  const [subTab, setSubTab] = useState<HomeSubTab>("summary");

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

  // Master-detail PvP inspector state
  const [pvpFilter, setPvpFilter] = useState<"all" | "kill" | "death">("all");
  const [pvpQuery, setPvpQuery] = useState("");
  const [selectedCombatId, setSelectedCombatId] = useState<number | null>(null);

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});
  const attemptedWeaponIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setNickInput(displayName);
    setSwitchError(null);
    setSyncError(null);
    setEditingIdentity(false);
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

  const topWeapons = useMemo(() => computeTopWeapons(combats, 5), [combats]);

  useEffect(() => {
    if (topWeapons.length === 0) return;
    let active = true;
    const unresolved = topWeapons.filter(
      (w) =>
        !resolvedWeaponNames[w.baseItemId] &&
        !attemptedWeaponIdsRef.current.has(w.baseItemId),
    );
    if (unresolved.length === 0) return;
    for (const w of unresolved) {
      attemptedWeaponIdsRef.current.add(w.baseItemId);
    }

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
    let ipSum = 0;
    let ipCount = 0;

    for (const c of combats) {
      if (c.outcome === "kill") kills += 1;
      else deaths += 1;
      if (c.player_item_power > 0) {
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
  const pveRoyalOther = Math.max(
    0,
    pveFame - (pveOutlands + pveAvalon + pveMists + pveHellgate + pveCorrupted),
  );
  const gatheringFame = lifetimeStats?.gathering_total ?? 0;
  const craftingFame = lifetimeStats?.crafting_total ?? 0;
  const fishingFame = lifetimeStats?.fishing_fame ?? 0;
  const farmingFame = lifetimeStats?.farming_fame ?? 0;
  const fishingFarmingTotal = fishingFame + farmingFame;
  const professionsTotal = gatheringFame + craftingFame + fishingFarmingTotal;
  const lifetimeTotalFame = killFame + pveFame + professionsTotal;

  const pveZoneRows = useMemo(() => {
    const entries = [
      {
        key: "outlands",
        label: isEs ? "Zona Negra" : "Outlands",
        value: pveOutlands,
      },
      {
        key: "royal_other",
        label: isEs ? "Continente Real / Otros" : "Royal Continent / Other",
        value: pveRoyalOther,
      },
      {
        key: "avalon",
        label: "Avalon",
        value: pveAvalon,
      },
      {
        key: "mists",
        label: isEs ? "Nieblas" : "Mists",
        value: pveMists,
      },
      {
        key: "corrupted",
        label: isEs ? "Corruptas" : "Corrupted",
        value: pveCorrupted,
      },
      {
        key: "hellgate",
        label: "Hellgate",
        value: pveHellgate,
      },
    ].sort((a, b) => b.value - a.value);

    const sum = entries.reduce((acc, e) => acc + Math.max(0, e.value), 0);
    const denom = Math.max(pveFame, sum);
    const maxVal = Math.max(1, ...entries.map((e) => e.value));

    return entries.map((e, idx) => {
      const pct = denom > 0 ? (e.value / denom) * 100 : 0;
      const pctLabel =
        e.value <= 0 ? "0%" : pct >= 1 ? `${Math.round(pct)}%` : "<1%";
      const barPct = e.value > 0 ? Math.max(2, (e.value / maxVal) * 100) : 0;
      return {
        ...e,
        pctLabel,
        barPct,
        isTop: idx === 0 && e.value > 0,
      };
    });
  }, [
    isEs,
    pveFame,
    pveOutlands,
    pveRoyalOther,
    pveAvalon,
    pveMists,
    pveCorrupted,
    pveHellgate,
  ]);

  const economyProfessionRows = useMemo(() => {
    const entries = [
      {
        key: "crafting",
        label: isEs ? "Crafteo" : "Crafting",
        value: craftingFame,
      },
      {
        key: "gathering",
        label: isEs ? "Recolección" : "Gathering",
        value: gatheringFame,
      },
      {
        key: "fishing",
        label: isEs ? "Pesca" : "Fishing",
        value: fishingFame,
      },
      {
        key: "farming",
        label: isEs ? "Agricultura" : "Farming",
        value: farmingFame,
      },
    ].sort((a, b) => b.value - a.value);

    const maxVal = Math.max(1, ...entries.map((e) => e.value));

    return entries.map((row, idx) => {
      const pct = professionsTotal > 0 ? (row.value / professionsTotal) * 100 : 0;
      const pctLabel =
        row.value <= 0 ? "0%" : pct >= 1 ? `${Math.round(pct)}%` : "<1%";
      const barPct = row.value > 0 ? Math.max(2, (row.value / maxVal) * 100) : 0;
      return {
        ...row,
        pctLabel,
        barPct,
        isTop: idx === 0 && row.value > 0,
      };
    });
  }, [
    isEs,
    craftingFame,
    gatheringFame,
    fishingFame,
    farmingFame,
    professionsTotal,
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
    if (pveRoyalOther > 0) {
      lines.push(
        `${isEs ? "Continente Real / Otros" : "Royal Continent / Other"}: ${formatSilver(pveRoyalOther, language)}`,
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
    pveRoyalOther,
  ]);

  const guildName = playerSnapshot?.guild_name ?? null;
  const allianceName = playerSnapshot?.alliance_name ?? null;
  const guildFullDisplay =
    formatGuildAlliance(guildName, allianceName) ?? t.homeNoGuild;

  const recentKills = playerSnapshot?.recent_kills ?? recentSummary.kills;
  const recentDeaths = playerSnapshot?.recent_deaths ?? recentSummary.deaths;
  const avgIpDisplay =
    recentSummary.avgIp > 0 ? formatSilver(recentSummary.avgIp, language) : "—";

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

    const inventory = activeCombat.victim_inventory ?? [];
    const totalBagCount = inventory.reduce((sum, it) => sum + Math.max(1, it.count), 0);

    const totalIp = Math.max(0, killerIp) + Math.max(0, victimIp);
    const killerIpPct =
      totalIp > 0
        ? Math.min(82, Math.max(18, Math.round((killerIp / totalIp) * 100)))
        : 50;
    const ipDiff = killerIp > 0 && victimIp > 0 ? killerIp - victimIp : 0;
    const participants = Math.max(
      1,
      Math.trunc(Number(activeCombat.participants_count) || 1),
    );
    const assists = Math.max(0, participants - 1);

    return {
      isKill,
      killerName,
      killerGuild,
      killerIp,
      killerEq,
      victimName,
      victimGuild,
      victimIp,
      victimEq,
      killerIpPct,
      ipDiff,
      participants,
      assists,
      inventory,
      totalBagCount,
      estSilver: Math.max(0, activeCombat.estimated_gear_value ?? 0),
      timeInfo: formatHumanTimestamp(activeCombat.timestamp, language),
    };
  }, [activeCombat, displayName, guildName, allianceName, language]);

  return (
    <div className="relative space-y-6">
      {/* ====================================================================
          COMMANDING FULL-BLEED HERO PROFILE BANNER (flows into global ambient canvas)
         ==================================================================== */}
      <section className="group/hero wl-animate-fade relative z-10 -mx-5 -mt-5 min-h-[290px] overflow-hidden xl:-mx-7 xl:min-h-[330px]">
        <img
          src={bannerUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover object-center brightness-[0.96]"
        />

        {/* Gentle side framing preserving artwork clarity */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(90deg, rgba(9,9,11,0.52) 0%, rgba(9,9,11,0.16) 28%, rgba(9,9,11,0.12) 68%, rgba(9,9,11,0.48) 100%)",
          }}
        />
        {/* Progressive bottom scrim merging seamlessly into the global ambient backdrop */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(9,9,11,0.12) 0%, rgba(9,9,11,0.05) 38%, rgba(9,9,11,0.54) 70%, rgba(9,9,11,0.88) 100%)",
          }}
        />

        {/* Hero Content */}
        <div className="relative z-10 flex min-h-[290px] w-full flex-col justify-between gap-6 px-5 pt-5 pb-7 xl:min-h-[330px] xl:px-7">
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
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#09090B]/65 px-2.5 text-[11.5px] font-medium text-zinc-200 opacity-60 transition-all duration-150 group-hover/hero:opacity-100 hover:border-white/[0.22] hover:bg-[#161619]/90 hover:text-white hover:opacity-100 focus-visible:opacity-100"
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
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.12] bg-[#09090B]/65 text-zinc-200 opacity-70 transition-all duration-150 group-hover/hero:opacity-100 hover:border-white/[0.22] hover:bg-[#161619]/90 hover:text-white hover:opacity-100 focus-visible:opacity-100 disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {/* Main Identity Row + Dominant Unboxed Trophy Stats */}
          <div className="flex flex-col justify-between gap-8 xl:flex-row xl:items-end">
            <div className="flex min-w-0 items-center gap-5 sm:gap-6">
              <button
                type="button"
                onClick={onOpenAvatarPicker}
                title={isEs ? "Cambiar avatar y marco" : "Change avatar & frame"}
                className="group relative h-[116px] w-[116px] shrink-0 overflow-visible rounded-full bg-transparent transition-transform duration-200 hover:scale-[1.035] focus:outline-none xl:h-[132px] xl:w-[132px]"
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
                      <span className="inline-flex h-2 w-2 rounded-full bg-[#52B788] ring-2 ring-[#52B788]/25" />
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

            {/* Right: Dominant Unboxed Trophy Stats */}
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
          CONTENT STAGE ABOVE AMBIENT WALLPAPER
         ==================================================================== */}
      <div className="relative z-10 space-y-6">
        {syncError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D9535F]/28 bg-[#111113]/90 px-4 py-2.5 text-[13px] text-zinc-200"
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

        {/* Sub-Tabs: Resumen & Trayectoria */}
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

        {subTab === "summary" ? (
          <div className="space-y-6">
            {/* ==============================================================
                1. ARMAS PRINCIPALES — BIG SIGNATURE ARSENAL STRIP
               ============================================================== */}
            <section className="wl-animate-card space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-display text-[17px] font-semibold tracking-[-0.02em] text-zinc-100">
                  {isEs ? "Armas principales" : "Signature weapons"}
                </h2>
                {topWeapons.length > 0 && (
                  <span className="tabular-nums text-[12px] text-zinc-400">
                    {isEs
                      ? `Basado en los últimos ${combats.length} combates`
                      : `Based on last ${combats.length} fights`}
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
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                  {topWeapons.map((weapon, idx) => {
                    const resolved = resolvedWeaponNames[weapon.baseItemId];
                    const shortName = resolved
                      ? resolved[language]
                      : fallbackShortWeaponName(weapon.familyKey, language);
                    const winRateTone =
                      weapon.winRate >= 55
                        ? "text-[#52B788]"
                        : weapon.winRate < 40
                          ? "text-[#D9535F]"
                          : "text-zinc-100";

                    return (
                      <div
                        key={weapon.familyKey}
                        className={`${GLASS_PANEL} group flex flex-col justify-between gap-3.5 p-4 transition-colors hover:border-white/[0.16] hover:bg-[#161619]/88`}
                      >
                        <div className="flex items-center gap-3.5">
                          <div className="relative shrink-0">
                            <AlbionItemIcon
                              itemId={weapon.sampleItemId}
                              quality={weapon.quality}
                              size={68}
                              alt={shortName}
                              className="!h-[68px] !w-[68px] transition-transform duration-200 group-hover:scale-[1.04]"
                            />
                            {idx === 0 && (
                              <span className="tabular-nums absolute -top-1.5 -left-1.5 rounded border border-[#D4B475]/35 bg-[#09090B]/92 px-1.5 py-0.5 text-[10px] font-bold leading-none text-[#D4B475]">
                                #1
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div
                              title={shortName}
                              className="truncate text-[14.5px] font-semibold leading-snug text-zinc-100"
                            >
                              {shortName}
                            </div>
                            <div className="tabular-nums flex items-baseline gap-2">
                              <span
                                className={`font-display text-[19px] font-bold leading-none ${winRateTone}`}
                              >
                                {weapon.winRate}%
                              </span>
                              <span className="text-[11.5px] text-zinc-400">
                                {isEs ? "victorias" : "win rate"}
                              </span>
                            </div>
                            <div className="tabular-nums text-[12px] text-zinc-400">
                              {weapon.uses}{" "}
                              {weapon.uses === 1
                                ? isEs
                                  ? "combate"
                                  : "fight"
                                : isEs
                                  ? "combates"
                                  : "fights"}
                            </div>
                          </div>
                        </div>

                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                          <div
                            className={`wl-animate-bar wl-bar-smooth h-full rounded-full ${
                              weapon.winRate >= 55
                                ? "bg-[#52B788]"
                                : weapon.winRate < 40
                                  ? "bg-[#D9535F]"
                                  : "bg-zinc-200"
                            }`}
                            style={{ width: `${Math.max(4, weapon.winRate)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* ==============================================================
                2. COMBATES RECIENTES — MASTER-DETAIL COMBAT & INVENTORY INSPECTOR
               ============================================================== */}
            <section className="wl-animate-card space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-[17px] font-semibold tracking-[-0.02em] text-zinc-100">
                  {isEs ? "Combates recientes" : "Recent combats"}
                </h2>
                <span className="tabular-nums text-[12px] text-zinc-400">
                  {recentKills} {isEs ? "bajas" : "kills"} · {recentDeaths}{" "}
                  {isEs ? "muertes" : "deaths"}
                </span>
              </div>

              <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[400px_minmax(0,1fr)]">
                {/* LEFT COLUMN: Clean Selectable List */}
                <div className={`${GLASS_PANEL} flex flex-col overflow-hidden self-start`}>
                  <div className="space-y-2.5 border-b border-white/[0.08] bg-[#0D0D10]/70 p-3.5">
                    <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#09090B]/90 p-0.5">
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
                          className={`tabular-nums flex-1 rounded-md px-2 py-1 text-[12px] transition-colors ${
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
                      <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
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
                          className="absolute top-2 right-2 text-zinc-500 hover:text-zinc-200"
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
                    <div className="max-h-[520px] divide-y divide-white/[0.06] overflow-y-auto">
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
                            className={`group/fight relative flex w-full items-center gap-3 px-4 py-3 text-left transition-colors ${
                              isSelected
                                ? "bg-[#161619]/95"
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
                                  <span className="shrink-0 text-[11px] font-medium text-zinc-500">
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
                                <span className="text-zinc-600">·</span>
                                <span
                                  title={combatTime.exactUtc}
                                  className="shrink-0 text-zinc-400"
                                >
                                  {combatTime.label}
                                </span>
                                {oppGuild && (
                                  <>
                                    <span className="text-zinc-600">·</span>
                                    <span className="truncate text-zinc-500">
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
                    <>
                      {/* Matchup Header — Clean Native Typography (Zero Tinted Pill Boxes) */}
                      <div className="border-b border-white/[0.08] bg-[#0D0D10]/70 px-5 py-4">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div className="min-w-0 space-y-1.5">
                            <div className="tabular-nums flex flex-wrap items-center gap-2 text-[13.5px] leading-none">
                              <span
                                className={`font-semibold tracking-tight ${
                                  inspectorDetails.isKill
                                    ? "text-[#52B788]"
                                    : "text-[#D9535F]"
                                }`}
                              >
                                {inspectorDetails.isKill
                                  ? isEs
                                    ? "Baja"
                                    : "Kill"
                                  : isEs
                                    ? "Muerte"
                                    : "Death"}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span
                                title={inspectorDetails.timeInfo.exactUtc}
                                className="font-medium text-zinc-300"
                              >
                                {inspectorDetails.timeInfo.label}
                              </span>
                              {isSoloDuel(activeCombat) && (
                                <>
                                  <span className="text-zinc-600">·</span>
                                  <span className="text-[12.5px] font-medium text-zinc-400">
                                    {isEs ? "Duelo 1v1" : "1v1 duel"}
                                  </span>
                                </>
                              )}
                            </div>

                            <h3 className="font-display flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-[23px] font-bold leading-tight tracking-[-0.025em] xl:text-[26px]">
                              <span
                                className={
                                  inspectorDetails.isKill
                                    ? "text-white"
                                    : "text-zinc-200"
                                }
                              >
                                {inspectorDetails.killerName}
                              </span>
                              <span className="text-[15px] font-normal text-zinc-500">
                                vs
                              </span>
                              <span
                                className={
                                  !inspectorDetails.isKill
                                    ? "text-white"
                                    : "text-zinc-300"
                                }
                              >
                                {inspectorDetails.victimName}
                              </span>
                            </h3>
                          </div>

                          {/* Right Matchup Silver & Fame */}
                          <div className="flex shrink-0 items-center gap-5 pt-0.5">
                            <div className="text-right">
                              <div className="text-[11.5px] font-medium text-zinc-400">
                                {isEs ? "Valor estimado" : "Estimated value"}
                              </div>
                              <div
                                title={
                                  inspectorDetails.estSilver > 0
                                    ? `${formatSilver(inspectorDetails.estSilver, language)} ${isEs ? "plata" : "silver"}`
                                    : undefined
                                }
                                className="font-display tabular-nums mt-1 inline-flex items-center gap-1.5 text-[20px] font-bold leading-none text-[#D4B475]"
                              >
                                <Coins className="h-4 w-4 text-[#D4B475]/80" />
                                <span>
                                  {inspectorDetails.estSilver > 0
                                    ? `~${formatCompactSilver(inspectorDetails.estSilver, language)} ${isEs ? "plata" : "silver"}`
                                    : "—"}
                                </span>
                              </div>
                            </div>

                            <div className="border-l border-white/[0.08] pl-5 text-right">
                              <div className="text-[11.5px] font-medium text-zinc-400">
                                {isEs ? "Fama" : "Fame"}
                              </div>
                              <div
                                title={formatSilver(activeCombat.fame, language)}
                                className={`font-display tabular-nums mt-1 text-[20px] font-bold leading-none ${
                                  inspectorDetails.isKill
                                    ? "text-[#52B788]"
                                    : "text-[#D9535F]"
                                }`}
                              >
                                {inspectorDetails.isKill ? "+" : "-"}
                                {formatCompactFame(activeCombat.fame)}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Compact Horizontal IP Face-Off Bar + Participant/Assist Summary */}
                      {(inspectorDetails.killerIp > 0 ||
                        inspectorDetails.victimIp > 0 ||
                        inspectorDetails.participants > 1) && (
                        <div className="space-y-2 border-b border-white/[0.08] bg-[#0D0D10]/45 px-5 py-3">
                          <div className="tabular-nums flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                            <div className="flex items-baseline gap-2">
                              <span className="font-display text-[14.5px] font-bold text-zinc-100">
                                {inspectorDetails.killerIp > 0
                                  ? `${formatSilver(inspectorDetails.killerIp, language)} IP`
                                  : "—"}
                              </span>
                              {inspectorDetails.ipDiff !== 0 && (
                                <span
                                  className={`text-[11.5px] font-semibold ${
                                    inspectorDetails.ipDiff > 0
                                      ? "text-[#52B788]"
                                      : "text-zinc-400"
                                  }`}
                                >
                                  {inspectorDetails.ipDiff > 0 ? "+" : ""}
                                  {formatSilver(inspectorDetails.ipDiff, language)}
                                </span>
                              )}
                            </div>

                            {inspectorDetails.participants > 1 && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] text-zinc-400">
                                <Users className="h-3.5 w-3.5 text-zinc-500" />
                                <span>
                                  {inspectorDetails.participants}{" "}
                                  {isEs ? "participantes" : "participants"} ·{" "}
                                  {inspectorDetails.assists}{" "}
                                  {inspectorDetails.assists === 1
                                    ? isEs
                                      ? "asistencia"
                                      : "assist"
                                    : isEs
                                      ? "asistencias"
                                      : "assists"}
                                </span>
                              </span>
                            )}

                            <div className="flex items-baseline gap-2">
                              <span className="font-display text-[14.5px] font-bold text-zinc-300">
                                {inspectorDetails.victimIp > 0
                                  ? `${formatSilver(inspectorDetails.victimIp, language)} IP`
                                  : "—"}
                              </span>
                            </div>
                          </div>

                          {(inspectorDetails.killerIp > 0 ||
                            inspectorDetails.victimIp > 0) && (
                            <div className="flex h-[5px] w-full overflow-hidden rounded-full bg-white/[0.06]">
                              <div
                                className="wl-bar-smooth h-full bg-[#52B788]/85"
                                style={{
                                  width: `${inspectorDetails.killerIpPct}%`,
                                }}
                              />
                              <div className="w-[2px] shrink-0 bg-[#09090B]" />
                              <div
                                className="wl-bar-smooth h-full flex-1 bg-[#D9535F]/80"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {/* Side-by-side Full Equipped Gear Loadouts (10 Slots, 50px icons) */}
                      <div className="grid grid-cols-1 divide-y divide-white/[0.07] md:grid-cols-2 md:divide-x md:divide-y-0">
                        <LoadoutPanel
                          roleLabel={isEs ? "Asesino" : "Killer"}
                          playerName={inspectorDetails.killerName}
                          guildDisplay={inspectorDetails.killerGuild}
                          equipment={inspectorDetails.killerEq}
                          itemPower={inspectorDetails.killerIp}
                          outcomeTone="killer"
                          isSelf={inspectorDetails.isKill}
                          language={language}
                        />
                        <LoadoutPanel
                          roleLabel={isEs ? "Víctima" : "Victim"}
                          playerName={inspectorDetails.victimName}
                          guildDisplay={inspectorDetails.victimGuild}
                          equipment={inspectorDetails.victimEq}
                          itemPower={inspectorDetails.victimIp}
                          outcomeTone="victim"
                          isSelf={!inspectorDetails.isKill}
                          language={language}
                        />
                      </div>

                      {/* Inventario de la víctima (Loot / Bag Grid) */}
                      <div className="border-t border-white/[0.08] bg-[#0D0D10]/55 px-5 py-3.5">
                        <div className="mb-2.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Backpack className="h-4 w-4 text-zinc-400" />
                            <h4 className="text-[13.5px] font-semibold text-zinc-200">
                              {isEs
                                ? "Inventario de la víctima"
                                : "Victim inventory"}
                            </h4>
                          </div>
                          {inspectorDetails.inventory.length > 0 && (
                            <span className="tabular-nums text-[12px] text-zinc-400">
                              {inspectorDetails.totalBagCount}{" "}
                              {inspectorDetails.totalBagCount === 1
                                ? isEs
                                  ? "objeto"
                                  : "item"
                                : isEs
                                  ? "objetos"
                                  : "items"}
                            </span>
                          )}
                        </div>

                        {inspectorDetails.inventory.length === 0 ? (
                          <div className="text-[12.5px] text-zinc-500">
                            {isEs ? "Inventario vacío" : "Empty inventory"}
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {inspectorDetails.inventory.map((item, idx) => {
                              const label =
                                (isEs ? item.name_es : item.name_en) ||
                                item.type_id;
                              return (
                                <div
                                  key={`${item.type_id}-${item.quality}-${idx}`}
                                  title={
                                    item.count > 1
                                      ? `${label} (x${item.count})`
                                      : label
                                  }
                                  className="relative flex h-[54px] w-[54px] items-center justify-center rounded-lg border border-white/[0.08] bg-[#111113]/90 transition-colors hover:border-white/[0.2]"
                                >
                                  <AlbionItemIcon
                                    itemId={item.type_id}
                                    quality={item.quality || 1}
                                    size={48}
                                    alt={label}
                                    className="!h-12 !w-12 !border-0 !bg-transparent"
                                  />
                                  {item.count > 1 && (
                                    <span className="tabular-nums absolute right-0.5 bottom-0.5 rounded border border-white/[0.16] bg-[#09090B]/92 px-1 py-0.5 text-[10px] font-bold leading-none text-zinc-100">
                                      x{item.count}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </section>
          </div>
        ) : (
          /* ================================================================
             TRAYECTORIA TAB — AUTHENTIC ALBION CHARACTER LEDGER
             ================================================================ */
          <section
            key="progression"
            className={`${GLASS_PANEL} wl-animate-card overflow-hidden`}
          >
            <div className="grid grid-cols-1 divide-y divide-white/[0.08] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
              {/* LEFT: Fama PvE por zona */}
              <div title={pveTooltip}>
                <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.08] px-6 pt-5 pb-3.5 xl:px-7 xl:pt-6">
                  <h2 className="font-display text-[16px] font-semibold tracking-[-0.02em] text-zinc-100">
                    {isEs ? "Fama PvE por zona" : "PvE fame by zone"}
                  </h2>
                  <span
                    title={formatSilver(pveFame, language)}
                    className="font-display tabular-nums text-[16px] font-bold text-[#D4B475]"
                  >
                    {formatCompactFame(pveFame)}
                  </span>
                </div>

                <div className="divide-y divide-white/[0.06] pb-1.5">
                  {pveZoneRows.map((zone, idx) => {
                    const iconMeta = PVE_ZONE_ICONS[zone.key];
                    return (
                      <div
                        key={zone.key}
                        title={`${zone.label}: ${formatSilver(zone.value, language)} (${zone.pctLabel})`}
                        style={{ animationDelay: `${idx * 42}ms` }}
                        className="wl-ledger-row group/row grid grid-cols-[minmax(160px,1.2fr)_minmax(72px,1fr)_auto_40px] items-center gap-4 px-6 py-3 transition-colors duration-150 hover:bg-white/[0.025] xl:px-7"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#0D0D10]/90 p-0.5 transition-all duration-150 group-hover/row:scale-[1.05] group-hover/row:border-white/[0.2] ${
                              zone.value > 0
                                ? "opacity-100"
                                : "opacity-45 grayscale-[0.45]"
                            }`}
                          >
                            <AlbionItemIcon
                              itemId={iconMeta.itemId}
                              quality={1}
                              size={36}
                              alt={zone.label}
                              fallbackIcon={iconMeta.fallbackIcon}
                              className="!h-[34px] !w-[34px] !border-0 !bg-transparent"
                            />
                          </div>
                          <span
                            className={`truncate text-[13.5px] font-medium ${
                              zone.value > 0 ? "text-zinc-100" : "text-zinc-500"
                            }`}
                          >
                            {zone.label}
                          </span>
                        </div>

                        <div className="h-[4px] w-full overflow-hidden rounded-full bg-white/[0.07]">
                          {zone.value > 0 && (
                            <div
                              className={`wl-ledger-bar wl-bar-smooth h-full rounded-full ${
                                zone.isTop ? "bg-[#D4B475]" : "bg-zinc-300/80"
                              }`}
                              style={{
                                width: `${zone.barPct}%`,
                                animationDelay: `${95 + idx * 45}ms`,
                              }}
                            />
                          )}
                        </div>

                        <span
                          className={`font-display tabular-nums text-right text-[14.5px] font-semibold leading-none ${
                            zone.value > 0 ? "text-zinc-100" : "text-zinc-600"
                          }`}
                        >
                          {formatCompactFame(zone.value)}
                        </span>

                        <span className="tabular-nums text-right text-[12px] font-medium text-zinc-500">
                          {zone.pctLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* RIGHT: Economía y oficios */}
              <div>
                <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.08] px-6 pt-5 pb-3.5 xl:px-7 xl:pt-6">
                  <h2 className="font-display text-[16px] font-semibold tracking-[-0.02em] text-zinc-100">
                    {isEs ? "Economía y oficios" : "Economy & professions"}
                  </h2>
                  <span
                    title={formatSilver(professionsTotal, language)}
                    className="font-display tabular-nums text-[16px] font-bold text-[#D4B475]"
                  >
                    {formatCompactFame(professionsTotal)}
                  </span>
                </div>

                <div className="divide-y divide-white/[0.06] pb-1.5">
                  {economyProfessionRows.map((row, idx) => {
                    const iconMeta = PROFESSION_ICONS[row.key];
                    return (
                      <div
                        key={row.key}
                        title={`${row.label}: ${formatSilver(row.value, language)} (${row.pctLabel})`}
                        style={{ animationDelay: `${(idx + 1) * 44}ms` }}
                        className="wl-ledger-row group/row grid grid-cols-[minmax(150px,1.15fr)_minmax(72px,1fr)_auto_40px] items-center gap-4 px-6 py-3 transition-colors duration-150 hover:bg-white/[0.025] xl:px-7"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#0D0D10]/90 p-0.5 transition-all duration-150 group-hover/row:scale-[1.05] group-hover/row:border-white/[0.2] ${
                              row.value > 0
                                ? "opacity-100"
                                : "opacity-45 grayscale-[0.45]"
                            }`}
                          >
                            <AlbionItemIcon
                              itemId={iconMeta.itemId}
                              quality={1}
                              size={36}
                              alt={row.label}
                              fallbackIcon={iconMeta.fallbackIcon}
                              className="!h-[34px] !w-[34px] !border-0 !bg-transparent"
                            />
                          </div>
                          <span
                            className={`truncate text-[13.5px] font-medium ${
                              row.value > 0 ? "text-zinc-100" : "text-zinc-500"
                            }`}
                          >
                            {row.label}
                          </span>
                        </div>

                        <div className="h-[4px] w-full overflow-hidden rounded-full bg-white/[0.07]">
                          {row.value > 0 && (
                            <div
                              className={`wl-ledger-bar wl-bar-smooth h-full rounded-full ${
                                row.isTop ? "bg-[#D4B475]" : "bg-zinc-300/80"
                              }`}
                              style={{
                                width: `${row.barPct}%`,
                                animationDelay: `${125 + idx * 45}ms`,
                              }}
                            />
                          )}
                        </div>

                        <span
                          className={`font-display tabular-nums text-right text-[14.5px] font-semibold leading-none ${
                            row.value > 0 ? "text-zinc-100" : "text-zinc-600"
                          }`}
                        >
                          {formatCompactFame(row.value)}
                        </span>

                        <span className="tabular-nums text-right text-[12px] font-medium text-zinc-500">
                          {row.pctLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        )}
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
