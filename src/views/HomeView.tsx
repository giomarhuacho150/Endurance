import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Coins,
  Globe,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  Swords,
  Trophy,
  Users,
  X,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import {
  CustomizableCard,
  CustomizeBanner,
  CustomizeToggleButton,
  InlineEmptyState,
  PageHeader,
} from "../components/ui";
import { playerInitials, resolvePlayerAvatar } from "../lib/avatar";
import {
  formatCompactFame,
  formatCompactSilver,
  formatHumanTimestamp,
  formatSilver,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import { getCardTintPreset, useSectionLayout } from "../lib/layoutPrefs";
import { api } from "../lib/tauri";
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
}

const HOME_DEFAULT_ORDER = ["profile", "weapons", "pvp"] as const;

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
    <div className="space-y-2.5 px-5 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-zinc-200">
          {title}
        </span>
        {itemPower > 0 && (
          <span className="tabular-nums text-[12px] font-semibold text-zinc-300">
            {formatSilver(itemPower, language)} IP
          </span>
        )}
      </div>
      {presentSlots.length === 0 ? (
        <div className="text-[12.5px] text-zinc-400">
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
                  size={36}
                  alt={label}
                />
                <span className="text-[10.5px] text-zinc-400">{label}</span>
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
}: HomeViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const displayName = playerSnapshot?.name ?? config.player_name ?? "";
  const playerServer = activeServer;

  const [customizing, setCustomizing] = useState(false);
  const layout = useSectionLayout("home", HOME_DEFAULT_ORDER);

  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nickInput, setNickInput] = useState(displayName);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // PvP history filters & row expansion
  const [pvpFilter, setPvpFilter] = useState<"all" | "kill" | "death">("all");
  const [pvpQuery, setPvpQuery] = useState("");
  const [expandedCombatId, setExpandedCombatId] = useState<number | null>(null);

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});

  useEffect(() => {
    setNickInput(displayName);
    setSwitchError(null);
    setSyncError(null);
    setEditingIdentity(false);
  }, [displayName, activeServer]);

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

  const pvpTotals = useMemo(() => {
    let killGearSilver = 0;
    let deathGearSilver = 0;
    for (const c of combats) {
      const val = Math.max(0, c.estimated_gear_value ?? 0);
      if (c.outcome === "kill") killGearSilver += val;
      else deathGearSilver += val;
    }
    return { killGearSilver, deathGearSilver };
  }, [combats]);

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
            : `We couldn't find that character in ${serverLabel(activeServer, language)}.`),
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

  // Verified Albion profile metrics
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

  const recentKills = playerSnapshot?.recent_kills ?? 0;
  const recentDeaths = playerSnapshot?.recent_deaths ?? 0;
  const recentTotal = recentKills + recentDeaths;
  const kdValue =
    recentTotal === 0
      ? "—"
      : recentDeaths === 0
        ? `${recentKills}.00`
        : (recentKills / recentDeaths).toFixed(2);
  const recentWinPct =
    recentTotal > 0 ? Math.round((recentKills / recentTotal) * 100) : 0;

  const maxWeaponUses = topWeapons[0]?.uses ?? 1;

  const avatarUrl = resolvePlayerAvatar(config, displayName);
  const mainWeaponId =
    playerSnapshot?.latest_equipment.MainHand?.Type ??
    config.player_main_weapon ??
    null;
  const mainWeaponQuality =
    playerSnapshot?.latest_equipment.MainHand?.Quality ?? 1;

  const cardTitles: Record<string, string> = {
    profile: isEs ? "Perfil" : "Profile",
    weapons: t.homeTopWeaponsTitle,
    pvp: t.navPvpHistory,
  };

  function renderProfileCard() {
    const tintPreset = getCardTintPreset(layout.getTint("profile"));
    return (
      <div className="relative">
        {/* Hero Row */}
        <div
          className="relative flex flex-wrap items-center justify-between gap-4 p-5"
          style={{
            background:
              "radial-gradient(ellipse 62% 85% at 14% 0%, rgba(226, 184, 102, 0.085), transparent 72%)",
          }}
        >
          <div className="flex min-w-0 items-center gap-4">
            <div className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-xl border border-white/[0.15] border-t-white/[0.24] bg-[#0B0B0F] shadow-[0_10px_28px_rgba(0,0,0,0.45)] sm:h-[80px] sm:w-[80px]">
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
                  size={80}
                  alt={displayName}
                  className="!h-full !w-full !rounded-none !border-0 !bg-transparent"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center text-[24px] font-bold tracking-tight text-zinc-50">
                  {playerInitials(displayName)}
                </span>
              )}
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center gap-2.5">
                {layout.getTint("profile") !== "neutral" && (
                  <span
                    className={`h-5 w-[3px] shrink-0 rounded-full ${tintPreset.barClass}`}
                  />
                )}
                <h2 className="truncate text-[26px] font-bold leading-tight tracking-tight text-zinc-50 sm:text-[30px]">
                  {displayName}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-[13px] font-medium ${
                    guildName
                      ? "border-white/[0.13] bg-white/[0.05] text-zinc-100"
                      : "border-white/[0.09] bg-white/[0.03] text-zinc-300"
                  }`}
                >
                  <Shield
                    className={`h-3.5 w-3.5 shrink-0 ${
                      guildName ? "text-[#E2B866]" : "text-zinc-400"
                    }`}
                  />
                  <span className="truncate">{guildFullDisplay}</span>
                </span>

                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.03] px-2.5 py-0.5 text-[12px] font-medium text-zinc-300">
                  <Globe className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{serverLabel(playerServer, language)}</span>
                </span>
              </div>
            </div>
          </div>

          {/* Switch Character Inline Form */}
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
                  className="wl-input w-48 rounded-lg px-3 py-1.5 text-[13px]"
                />
                <button
                  type="submit"
                  disabled={syncingPlayer || !nickInput.trim()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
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
                  className="wl-btn-secondary rounded-lg p-1.5 text-zinc-300 hover:text-zinc-50"
                  aria-label={isEs ? "Cancelar" : "Cancel"}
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
            <button
              type="button"
              onClick={() => {
                setNickInput(displayName);
                setSwitchError(null);
                setEditingIdentity(true);
              }}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
            >
              <Pencil className="h-3.5 w-3.5 text-zinc-400" />
              <span>{t.homeChangePlayer}</span>
            </button>
          )}
        </div>

        {/* Hairline Metrics Strip */}
        <div className="relative grid grid-cols-2 divide-y divide-white/[0.07] border-t border-white/[0.07] bg-white/[0.012] sm:divide-y-0 sm:divide-x lg:grid-cols-4">
          <div className="px-5 py-4">
            <div className="text-[12px] font-medium text-zinc-400">
              {t.homePvpFame}
            </div>
            <div
              title={formatSilver(killFame, language)}
              className="tabular-nums mt-1.5 text-[28px] font-bold leading-none tracking-tight text-zinc-50"
            >
              {formatCompactFame(killFame)}
            </div>
            <div className="tabular-nums mt-1 truncate text-[11.5px] text-zinc-400">
              {formatSilver(killFame, language)}
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-[12px] font-medium text-zinc-400">
              {t.homePveFame}
            </div>
            <div
              title={formatSilver(pveFame, language)}
              className="tabular-nums mt-1.5 text-[28px] font-bold leading-none tracking-tight text-[#E2B866]"
            >
              {formatCompactFame(pveFame)}
            </div>
            <div className="tabular-nums mt-1 truncate text-[11.5px] text-zinc-400">
              {formatSilver(pveFame, language)}
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-[12px] font-medium text-zinc-400">
              {t.homeFameRatio}
            </div>
            <div
              className={`tabular-nums mt-1.5 text-[28px] font-bold leading-none tracking-tight ${
                fameRatio >= 1
                  ? "text-[#34D399]"
                  : fameRatio > 0
                    ? "text-[#F87171]"
                    : "text-zinc-50"
              }`}
            >
              {fameRatio.toFixed(2)}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-zinc-400">
              <span className="truncate">
                {isEs ? "Fama muerte" : "Death fame"}
              </span>
              <span
                title={formatSilver(deathFame, language)}
                className="tabular-nums shrink-0 font-medium text-zinc-200"
              >
                {formatCompactFame(deathFame)}
              </span>
            </div>
            <div className="mt-1.5 flex h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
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

          <div className="px-5 py-4">
            <div className="text-[12px] font-medium text-zinc-400">
              {t.homeGuildAlliance}
            </div>
            <div className="mt-1.5 truncate text-[20px] font-bold leading-snug tracking-tight text-zinc-50">
              {guildName ?? t.homeNoGuild}
            </div>
            <div className="mt-1 truncate text-[12px] text-zinc-400">
              {allianceName
                ? `${isEs ? "Alianza" : "Alliance"} [${allianceName}]`
                : serverLabel(playerServer, language)}
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderWeaponsCard() {
    const tint = layout.getTint("weapons");
    const tintPreset = getCardTintPreset(tint);
    return (
      <div className="relative">
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
              {t.homeTopWeaponsTitle}
            </h3>
          </div>
        </div>

        {topWeapons.length === 0 ? (
          <InlineEmptyState
            message={isEs ? "Sin combates recientes." : "No recent combats."}
          />
        ) : (
          <div className="divide-y divide-white/[0.07]">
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
                  className="group flex items-center gap-3.5 px-5 py-3 transition-colors hover:bg-white/[0.025]"
                >
                  <span
                    className={`tabular-nums w-5 shrink-0 text-center text-[12.5px] font-semibold ${
                      idx === 0 ? "text-[#E2B866]" : "text-zinc-400"
                    }`}
                  >
                    {idx + 1}
                  </span>

                  <div className="shrink-0">
                    <AlbionItemIcon
                      itemId={weapon.sampleItemId}
                      quality={weapon.quality}
                      size={40}
                      alt={shortName}
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate text-[14px] font-semibold text-zinc-50">
                        {shortName}
                      </span>

                      <div className="tabular-nums flex items-center gap-3 text-[12.5px] font-semibold">
                        <span className="inline-flex items-center gap-1 text-zinc-200">
                          <Swords className="h-3.5 w-3.5 text-zinc-400" />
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

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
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
                            className="h-full bg-gradient-to-r from-rose-500/85 to-rose-400/85"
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
      </div>
    );
  }

  function renderPvpCard() {
    const tint = layout.getTint("pvp");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative">
        {/* Header + Filter Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
              {t.navPvpHistory}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#0B0B0F]/80 p-0.5">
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
                  className={`tabular-nums rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                    pvpFilter === key
                      ? key === "kill"
                        ? "bg-[#34D399] text-[#08080A]"
                        : key === "death"
                          ? "bg-[#F87171] text-[#08080A]"
                          : "bg-zinc-50 text-[#08080A]"
                      : "text-zinc-300 hover:text-zinc-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative w-56">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-400" />
              <input
                value={pvpQuery}
                onChange={(e) => setPvpQuery(e.target.value)}
                placeholder={
                  isEs
                    ? "Rival, gremio o alianza..."
                    : "Opponent, guild or alliance..."
                }
                className="wl-input w-full rounded-lg py-1.5 pr-3 pl-8 text-[12.5px]"
              />
            </div>
          </div>
        </div>

        {/* Compact K/D & IP Hairline Summary Strip */}
        <div className="grid grid-cols-2 divide-y divide-white/[0.07] border-b border-white/[0.07] bg-white/[0.012] sm:grid-cols-4 sm:divide-y-0 sm:divide-x">
          <div className="px-5 py-3.5">
            <div className="text-[11.5px] font-medium text-zinc-400">
              {t.combatsKills}
            </div>
            <div className="tabular-nums mt-1 flex items-baseline gap-2">
              <span className="text-[24px] font-bold leading-none tracking-tight text-[#34D399]">
                {recentKills}
              </span>
              {pvpTotals.killGearSilver > 0 && (
                <span className="truncate text-[11.5px] text-zinc-400">
                  ~{formatCompactSilver(pvpTotals.killGearSilver, language)}
                </span>
              )}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11.5px] font-medium text-zinc-400">
              {t.combatsDeaths}
            </div>
            <div className="tabular-nums mt-1 flex items-baseline gap-2">
              <span className="text-[24px] font-bold leading-none tracking-tight text-[#F87171]">
                {recentDeaths}
              </span>
              {pvpTotals.deathGearSilver > 0 && (
                <span className="truncate text-[11.5px] text-zinc-400">
                  ~{formatCompactSilver(pvpTotals.deathGearSilver, language)}
                </span>
              )}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11.5px] font-medium text-zinc-400">K/D</div>
            <div className="tabular-nums mt-1 flex items-baseline gap-2">
              <span className="text-[24px] font-bold leading-none tracking-tight text-zinc-50">
                {kdValue}
              </span>
              {recentTotal > 0 && (
                <span className="text-[11.5px] text-zinc-400">
                  {recentWinPct}% WR
                </span>
              )}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11.5px] font-medium text-zinc-400">
              {t.homeAvgIp}
            </div>
            <div className="tabular-nums mt-1 flex items-baseline gap-2">
              <span className="text-[24px] font-bold leading-none tracking-tight text-[#E2B866]">
                {playerSnapshot && playerSnapshot.latest_item_power > 0
                  ? formatSilver(playerSnapshot.latest_item_power, language)
                  : "—"}
              </span>
              <span className="text-[11.5px] text-zinc-400">IP</span>
            </div>
          </div>
        </div>

        {/* Combat List */}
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
                  className="wl-btn-secondary rounded-lg px-3 py-1 text-[12px]"
                >
                  {isEs ? "Limpiar filtro" : "Clear filter"}
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="divide-y divide-white/[0.07]">
            {filteredCombats.map((combat: PlayerCombatEntry) => {
              const isKill = combat.outcome === "kill";
              const isExpanded = expandedCombatId === combat.event_id;
              const estGear = Math.max(0, combat.estimated_gear_value ?? 0);

              const previewEquipment =
                isKill &&
                extractSlots(combat.opponent_equipment, INLINE_SLOTS).length > 0
                  ? combat.opponent_equipment
                  : combat.player_equipment;
              const inlineGear = extractSlots(previewEquipment, INLINE_SLOTS);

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
                <div key={combat.event_id} className="transition-colors">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCombatId(isExpanded ? null : combat.event_id)
                    }
                    className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-white/[0.03]"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span
                        className={`h-9 w-[3px] shrink-0 rounded-full ${
                          isKill ? "bg-[#34D399]" : "bg-[#F87171]"
                        }`}
                      />

                      <div className="shrink-0">
                        <AlbionItemIcon
                          itemId={combat.player_weapon ?? ""}
                          quality={combat.player_weapon_quality}
                          size={40}
                          alt={playerWeaponName}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                              isKill
                                ? "border-[#34D399]/35 bg-[#34D399]/12 text-[#6EE7B7]"
                                : "border-[#F87171]/35 bg-[#F87171]/12 text-[#FCA5A5]"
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
                          <span className="truncate text-[14px] font-semibold text-zinc-50">
                            {combat.opponent_name}
                          </span>
                          {guildAllianceText && (
                            <span className="inline-flex max-w-full items-center gap-1 truncate rounded border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[11.5px] font-medium text-zinc-200">
                              <Shield className="h-3 w-3 shrink-0 text-[#E2B866]" />
                              <span className="truncate">
                                {guildAllianceText}
                              </span>
                            </span>
                          )}
                          {combat.participants_count === 1 && (
                            <span className="rounded border border-white/[0.12] bg-white/[0.05] px-1.5 py-0.5 text-[11px] font-semibold text-zinc-200">
                              1v1
                            </span>
                          )}
                        </div>

                        <div className="tabular-nums mt-1 flex flex-wrap items-center gap-2 text-[12px] text-zinc-300">
                          <span title={combatTime.exactUtc}>
                            {combatTime.label}
                          </span>
                          <span className="text-zinc-500">·</span>
                          <span className="inline-flex items-center gap-1">
                            <Users className="h-3 w-3 text-zinc-400" />
                            {combat.participants_count}
                          </span>
                          <span className="text-zinc-500">·</span>
                          <span>
                            <strong className="font-semibold text-zinc-50">
                              {combat.player_item_power}
                            </strong>{" "}
                            vs {combat.opponent_item_power} IP
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Inline Gear Strip + Estimated Value + Fame */}
                    <div className="flex items-center gap-3.5">
                      {inlineGear.length > 0 && (
                        <div className="hidden items-center gap-1 xl:flex">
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
                            ? `${formatSilver(estGear, language)} silver`
                            : undefined
                        }
                        className="tabular-nums w-24 text-right"
                      >
                        <div className="inline-flex items-center justify-end gap-1 text-[13px] font-semibold text-[#E2B866]">
                          <Coins className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {estGear > 0
                              ? `~${formatCompactSilver(estGear, language)}`
                              : "—"}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {isEs ? "Valor est." : "Est. value"}
                        </div>
                      </div>

                      <div className="tabular-nums w-20 text-right">
                        <div
                          className={`text-[13.5px] font-semibold ${
                            isKill ? "text-[#34D399]" : "text-[#F87171]"
                          }`}
                        >
                          {isKill ? "+" : "-"}
                          {formatCompactFame(combat.fame)}
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {isEs ? "Fama" : "Fame"}
                        </div>
                      </div>

                      <span className="text-zinc-400">
                        {isExpanded ? (
                          <ChevronUp className="h-4 w-4" />
                        ) : (
                          <ChevronDown className="h-4 w-4" />
                        )}
                      </span>
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="grid grid-cols-1 divide-y divide-white/[0.07] border-t border-white/[0.07] bg-white/[0.02] md:grid-cols-2 md:divide-y-0 md:divide-x">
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
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-6">
      <PageHeader
        title={t.navHome}
        actions={
          <>
            <CustomizeToggleButton
              active={customizing}
              language={language}
              onToggle={() => setCustomizing((v) => !v)}
            />
            <button
              type="button"
              disabled={syncingPlayer}
              onClick={() => void handleQuickRefresh()}
              className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
              <span>{t.homeSyncBtn}</span>
            </button>
          </>
        }
      />

      {customizing && (
        <CustomizeBanner
          language={language}
          canReset={layout.isCustomized}
          onReset={layout.reset}
          onDone={() => setCustomizing(false)}
        />
      )}

      {syncError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F87171]/35 bg-[#F87171]/12 px-4 py-2.5 text-[13px] text-[#FCA5A5]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#F87171]" />
            <span>{syncError}</span>
          </div>
          <button
            type="button"
            disabled={syncingPlayer}
            onClick={() => void handleQuickRefresh()}
            className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1 text-[12px]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
            />
            <span>{isEs ? "Reintentar" : "Retry"}</span>
          </button>
        </div>
      )}

      <div className="space-y-4">
        {layout.order.map((cardId, idx) => (
          <CustomizableCard
            key={cardId}
            cardId={cardId}
            title={cardTitles[cardId] ?? cardId}
            tint={layout.getTint(cardId)}
            customizing={customizing}
            index={idx}
            total={layout.order.length}
            language={language}
            isDragging={layout.draggingId === cardId}
            isDragOver={layout.dragOverId === cardId}
            onMoveUp={() => layout.moveUp(cardId)}
            onMoveDown={() => layout.moveDown(cardId)}
            onChangeTint={(tint) => layout.setTint(cardId, tint)}
            onDragStart={layout.handleDragStart}
            onDragOver={layout.handleDragOver}
            onDrop={layout.handleDrop}
            onDragEnd={layout.handleDragEnd}
            className="overflow-hidden"
          >
            {cardId === "profile" && renderProfileCard()}
            {cardId === "weapons" && renderWeaponsCard()}
            {cardId === "pvp" && renderPvpCard()}
          </CustomizableCard>
        ))}
      </div>
    </div>
  );
}
