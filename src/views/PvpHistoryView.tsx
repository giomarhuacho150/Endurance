import { useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Coins,
  RefreshCw,
  Search,
  Shield,
  Skull,
  Swords,
  Users,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { KpiCard, PageHeader, Panel } from "../components/ui";
import {
  formatCompactFame,
  formatCompactSilver,
  formatSilver,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import { fallbackShortWeaponName, weaponFamilyKey } from "../lib/weapons";
import type {
  AlbionServer,
  EquipmentSlot,
  KillboardEquipment,
  Language,
  PlayerCombatEntry,
  PlayerProfileSnapshot,
} from "../types/pandora";

interface PvpHistoryViewProps {
  language: Language;
  playerSnapshot: PlayerProfileSnapshot | null;
  syncingPlayer: boolean;
  onSyncPlayer: (
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
    options?: { silentErrorToast?: boolean },
  ) => Promise<SyncPlayerResult>;
}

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
    <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#08080A]/75 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-[#D4D4D8]">
          {title}
        </span>
        {itemPower > 0 && (
          <span className="tabular-nums rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-semibold text-[#FAFAFA]">
            {formatSilver(itemPower, language)} IP
          </span>
        )}
      </div>
      {presentSlots.length === 0 ? (
        <div className="text-[12px] text-[#8E8E93]">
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
                <span className="text-[10px] text-[#8E8E93]">{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PvpHistoryView({
  language,
  playerSnapshot,
  syncingPlayer,
  onSyncPlayer,
}: PvpHistoryViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [filter, setFilter] = useState<"all" | "kill" | "death">("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const combats = playerSnapshot?.combats ?? [];

  const filteredCombats = useMemo(() => {
    const q = query.trim().toLowerCase();
    return combats.filter((c) => {
      if (filter !== "all" && c.outcome !== filter) return false;
      if (q) {
        const matchName = c.opponent_name.toLowerCase().includes(q);
        const matchGuild = c.opponent_guild.toLowerCase().includes(q);
        const matchAlliance = c.opponent_alliance.toLowerCase().includes(q);
        if (!matchName && !matchGuild && !matchAlliance) return false;
      }
      return true;
    });
  }, [combats, filter, query]);

  const totals = useMemo(() => {
    let killGearSilver = 0;
    let deathGearSilver = 0;
    for (const c of combats) {
      const val = Math.max(0, c.estimated_gear_value ?? 0);
      if (c.outcome === "kill") killGearSilver += val;
      else deathGearSilver += val;
    }
    return { killGearSilver, deathGearSilver };
  }, [combats]);

  async function handleRefresh() {
    if (!playerSnapshot) return;
    setSyncError(null);
    const res = await onSyncPlayer(
      playerSnapshot.server,
      playerSnapshot.name,
      playerSnapshot.player_id,
      { silentErrorToast: true },
    );
    if (!res.ok) {
      setSyncError(
        res.error ||
          (isEs
            ? "No se pudo actualizar el historial PvP desde la Killboard."
            : "Could not refresh PvP history from Albion Killboard."),
      );
    }
  }

  const headerSubtitle = playerSnapshot
    ? [
        playerSnapshot.name,
        playerSnapshot.guild_name
          ? playerSnapshot.alliance_name
            ? `[${playerSnapshot.alliance_name}] ${playerSnapshot.guild_name}`
            : playerSnapshot.guild_name
          : null,
        serverLabel(playerSnapshot.server, language),
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.navPvpHistory}
        subtitle={headerSubtitle}
        actions={
          playerSnapshot ? (
            <button
              type="button"
              disabled={syncingPlayer}
              onClick={() => void handleRefresh()}
              className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13.5px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
              <span>{t.homeSyncBtn}</span>
            </button>
          ) : undefined
        }
      />

      {syncError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F87171]/30 bg-[#F87171]/10 px-4 py-3 text-[13px] text-[#FCA5A5]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#F87171]" />
            <span>{syncError}</span>
          </div>
          <button
            type="button"
            disabled={syncingPlayer}
            onClick={() => void handleRefresh()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#F87171]/40 bg-[#F87171]/15 px-3 py-1 text-[12px] font-semibold text-[#FAFAFA] hover:bg-[#F87171]/25"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
            />
            <span>{isEs ? "Reintentar" : "Retry"}</span>
          </button>
        </div>
      )}

      {playerSnapshot && (
        <>
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard
              label={t.homePvpFame}
              value={formatCompactFame(playerSnapshot.kill_fame)}
              sub={formatSilver(playerSnapshot.kill_fame, language)}
              icon={Swords}
            />
            <KpiCard
              label={t.combatsKills}
              value={String(playerSnapshot.recent_kills)}
              sub={
                totals.killGearSilver > 0
                  ? `~${formatCompactSilver(totals.killGearSilver, language)} ${isEs ? "equipo" : "gear"}`
                  : isEs
                    ? "Recientes"
                    : "Recent"
              }
              icon={Swords}
              tone="emerald"
            />
            <KpiCard
              label={t.combatsDeaths}
              value={String(playerSnapshot.recent_deaths)}
              sub={
                totals.deathGearSilver > 0
                  ? `~${formatCompactSilver(totals.deathGearSilver, language)} ${isEs ? "perdido" : "lost"}`
                  : isEs
                    ? "Recientes"
                    : "Recent"
              }
              icon={Skull}
              tone="rose"
            />
            <KpiCard
              label={t.homeAvgIp}
              value={
                playerSnapshot.latest_item_power > 0
                  ? formatSilver(playerSnapshot.latest_item_power, language)
                  : "—"
              }
              sub={`Ratio ${playerSnapshot.fame_ratio.toFixed(2)}`}
              icon={Shield}
              tone="gold"
            />
          </div>

          {/* Combat Feed Panel */}
          <Panel className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
              {/* Quick Kill / Death Filters */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["all", `${t.combatsAll} (${combats.length})`],
                    ["kill", `${t.combatsKills} (${playerSnapshot.recent_kills})`],
                    [
                      "death",
                      `${t.combatsDeaths} (${playerSnapshot.recent_deaths})`,
                    ],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`tabular-nums rounded-lg px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${
                      filter === key
                        ? key === "kill"
                          ? "bg-[#34D399] text-[#08080A]"
                          : key === "death"
                            ? "bg-[#F87171] text-[#08080A]"
                            : "bg-[#FAFAFA] text-[#08080A]"
                        : "border border-white/[0.07] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-64">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-[#8E8E93]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    isEs
                      ? "Filtrar rival, gremio o alianza..."
                      : "Filter opponent, guild or alliance..."
                  }
                  className="wl-input w-full rounded-lg py-1.5 pr-3 pl-8 text-[13px]"
                />
              </div>
            </div>

            {filteredCombats.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.09] bg-white/[0.04]">
                  <Skull className="h-5 w-5 text-[#98989F]" />
                </div>
                <p className="text-[14px] font-medium text-[#FAFAFA]">
                  {combats.length === 0
                    ? isEs
                      ? "Sin bajas ni muertes recientes en la Killboard."
                      : "No recent kills or deaths on Albion Killboard."
                    : isEs
                      ? "Ningún combate coincide con el filtro actual."
                      : "No combats match the current filter."}
                </p>
                {combats.length === 0 && (
                  <button
                    type="button"
                    disabled={syncingPlayer}
                    onClick={() => void handleRefresh()}
                    className="wl-btn-secondary mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px]"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
                    />
                    <span>{t.homeSyncBtn}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {filteredCombats.map((combat: PlayerCombatEntry) => {
                  const isKill = combat.outcome === "kill";
                  const isExpanded = expandedId === combat.event_id;
                  const estGear = Math.max(0, combat.estimated_gear_value ?? 0);

                  // Inline gear preview shows the dropped/lost gear set (victim on kill, player on death)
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

                  return (
                    <div key={combat.event_id} className="transition-colors">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedId(isExpanded ? null : combat.event_id)
                        }
                        className="flex w-full flex-wrap items-center justify-between gap-4 px-5 py-3.5 text-left transition-colors hover:bg-white/[0.03]"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3.5">
                          <span
                            className={`h-10 w-[3px] shrink-0 rounded-full ${
                              isKill ? "bg-[#34D399]" : "bg-[#F87171]"
                            }`}
                          />

                          {/* Player Weapon Icon */}
                          <div className="relative shrink-0">
                            <AlbionItemIcon
                              itemId={combat.player_weapon ?? ""}
                              quality={combat.player_weapon_quality}
                              size={42}
                              alt={playerWeaponName}
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ${
                                  isKill
                                    ? "border-[#34D399]/30 bg-[#34D399]/12 text-[#34D399]"
                                    : "border-[#F87171]/30 bg-[#F87171]/12 text-[#F87171]"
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
                              <span className="truncate text-[14.5px] font-semibold text-[#FAFAFA]">
                                {combat.opponent_name}
                              </span>
                              {guildAllianceText && (
                                <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11.5px] font-medium text-[#D4D4D8]">
                                  <Shield className="h-3 w-3 shrink-0 text-[#E2B866]/80" />
                                  <span className="truncate">
                                    {guildAllianceText}
                                  </span>
                                </span>
                              )}
                              {combat.participants_count === 1 && (
                                <span className="rounded-md border border-[#E2B866]/30 bg-[#E2B866]/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-[#E2B866]">
                                  1v1
                                </span>
                              )}
                            </div>

                            <div className="tabular-nums mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[#98989F]">
                              <span>
                                {combat.timestamp
                                  .replace("T", " ")
                                  .slice(0, 16)}{" "}
                                UTC
                              </span>
                              <span className="text-white/20">·</span>
                              <span className="inline-flex items-center gap-1">
                                <Users className="h-3 w-3" />
                                {combat.participants_count}
                              </span>
                              <span className="text-white/20">·</span>
                              <span>
                                <strong className="font-semibold text-[#FAFAFA]">
                                  {combat.player_item_power}
                                </strong>{" "}
                                vs {combat.opponent_item_power} IP
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Compact Gear Strip + Estimated Value + Fame */}
                        <div className="flex items-center gap-4">
                          {inlineGear.length > 0 && (
                            <div className="hidden items-center gap-1 xl:flex">
                              {inlineGear.map((slot, idx) => (
                                <AlbionItemIcon
                                  key={`${combat.event_id}-${idx}-${slot.Type}`}
                                  itemId={slot.Type}
                                  quality={slot.Quality || 1}
                                  size={28}
                                  alt={isEs ? "Equipo" : "Gear"}
                                />
                              ))}
                            </div>
                          )}

                          {/* Estimated Gear Value */}
                          <div
                            title={
                              estGear > 0
                                ? `${formatSilver(estGear, language)} silver`
                                : undefined
                            }
                            className="tabular-nums w-24 text-right"
                          >
                            <div className="inline-flex items-center justify-end gap-1 text-[13.5px] font-semibold text-[#E2B866]">
                              <Coins className="h-3.5 w-3.5 shrink-0 opacity-85" />
                              <span>
                                {estGear > 0
                                  ? `~${formatCompactSilver(estGear, language)}`
                                  : "—"}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#8E8E93]">
                              {isEs ? "Valor est." : "Est. value"}
                            </div>
                          </div>

                          {/* Fame */}
                          <div className="tabular-nums w-20 text-right">
                            <div
                              className={`text-[14px] font-semibold ${
                                isKill ? "text-[#34D399]" : "text-[#F87171]"
                              }`}
                            >
                              {isKill ? "+" : "-"}
                              {formatCompactFame(combat.fame)}
                            </div>
                            <div className="text-[11px] text-[#8E8E93]">
                              {isEs ? "Fama" : "Fame"}
                            </div>
                          </div>

                          <span className="text-[#8E8E93]">
                            {isExpanded ? (
                              <ChevronUp className="h-4 w-4" />
                            ) : (
                              <ChevronDown className="h-4 w-4" />
                            )}
                          </span>
                        </div>
                      </button>

                      {/* Expanded Gear Comparison */}
                      {isExpanded && (
                        <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] bg-white/[0.015] px-5 py-3.5 md:grid-cols-2">
                          <EquipmentStrip
                            title={
                              isEs
                                ? `Tu equipo (${playerSnapshot.name})`
                                : `Your gear (${playerSnapshot.name})`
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
          </Panel>
        </>
      )}
    </div>
  );
}
