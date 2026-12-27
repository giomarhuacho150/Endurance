import { useMemo, useState } from "react";
import { RefreshCw, Search, Users } from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { KpiCard, PageHeader, Panel } from "../components/ui";
import { formatHumanTimestamp, formatSilver, serverLabel, TEXT } from "../lib/i18n";
import type {
  AlbionServer,
  EquipmentSlot,
  KillboardEquipment,
  Language,
  PlayerProfileSnapshot,
} from "../types/pandora";

interface CombatsViewProps {
  language: Language;
  activeServer: AlbionServer;
  playerSnapshot: PlayerProfileSnapshot | null;
  syncingPlayer: boolean;
  onSyncPlayer: (
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
  ) => Promise<unknown>;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];
const COMPACT_SLOTS: (keyof KillboardEquipment)[] = [
  "MainHand",
  "OffHand",
  "Head",
  "Armor",
  "Shoes",
  "Cape",
];

function formatCompactFame(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  if (abs >= 1_000_000_000) return `${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(abs / 1_000).toFixed(0)}K`;
  return String(Math.trunc(abs));
}

export function CombatsView({
  language,
  activeServer,
  playerSnapshot,
  syncingPlayer,
  onSyncPlayer,
}: CombatsViewProps) {
  const t = TEXT[language];
  const [filter, setFilter] = useState<"all" | "kill" | "death">("all");
  const [query, setQuery] = useState("");
  const [nickInput, setNickInput] = useState(playerSnapshot?.name ?? "");
  const [serverInput, setServerInput] = useState<AlbionServer>(
    playerSnapshot?.server ?? activeServer,
  );

  const filteredCombats = useMemo(() => {
    if (!playerSnapshot) return [];
    const q = query.trim().toLowerCase();
    return playerSnapshot.combats.filter((c) => {
      if (filter !== "all" && c.outcome !== filter) return false;
      if (
        q &&
        !c.opponent_name.toLowerCase().includes(q) &&
        !c.opponent_guild.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [playerSnapshot, filter, query]);

  async function handleSyncForm(e: React.FormEvent) {
    e.preventDefault();
    const clean = nickInput.trim();
    if (!clean) return;
    await onSyncPlayer(serverInput, clean, null);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.combatsTitle}
        subtitle={
          playerSnapshot
            ? `${playerSnapshot.name} · ${serverLabel(playerSnapshot.server, language)}`
            : undefined
        }
        actions={
          playerSnapshot ? (
            <button
              type="button"
              disabled={syncingPlayer}
              onClick={() =>
                void onSyncPlayer(
                  playerSnapshot.server,
                  playerSnapshot.name,
                  playerSnapshot.player_id,
                )
              }
              className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13.5px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
              />
              <span>{t.homeSyncBtn}</span>
            </button>
          ) : (
            <form
              onSubmit={(e) => void handleSyncForm(e)}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                value={nickInput}
                onChange={(e) => setNickInput(e.target.value)}
                placeholder={t.homeNickPlaceholder}
                className="wl-input w-44 rounded-lg px-3 py-2 text-[13.5px]"
              />
              <select
                value={serverInput}
                onChange={(e) => setServerInput(e.target.value as AlbionServer)}
                className="wl-input rounded-lg px-3 py-2 text-[13.5px]"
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
                className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13.5px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
                />
                <span>{t.homeSyncBtn}</span>
              </button>
            </form>
          )
        }
      />

      {playerSnapshot && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard
              label={t.homePvpFame}
              value={formatCompactFame(playerSnapshot.kill_fame)}
              sub={formatSilver(playerSnapshot.kill_fame, language)}
            />
            <KpiCard
              label={t.combatsKills}
              value={String(playerSnapshot.recent_kills)}
              sub={language === "es" ? "Recientes" : "Recent"}
              tone="emerald"
            />
            <KpiCard
              label={t.combatsDeaths}
              value={String(playerSnapshot.recent_deaths)}
              sub={language === "es" ? "Recientes" : "Recent"}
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
            />
          </div>

          <Panel className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ["all", `${t.combatsAll} (${playerSnapshot.combats.length})`],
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
                    className={`tabular-nums rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                      filter === key
                        ? "bg-[#FAFAFA] text-[#08080A] font-semibold"
                        : "border border-white/[0.07] bg-[#17171A] text-[#8E8E93] hover:text-[#FAFAFA]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-60">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-[#8E8E93]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    language === "es"
                      ? "Filtrar rival o gremio..."
                      : "Filter opponent or guild..."
                  }
                  className="wl-input w-full rounded-lg py-1.5 pr-3 pl-8 text-[13px]"
                />
              </div>
            </div>

            {filteredCombats.length === 0 ? (
              <div className="px-5 py-8 text-[13px] text-[#8E8E93]">
                {language === "es"
                  ? "No hay combates que coincidan con el filtro."
                  : "No combats match the current filter."}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {filteredCombats.map((combat) => {
                  const isKill = combat.outcome === "kill";
                  const gearSlots: EquipmentSlot[] = COMPACT_SLOTS.map(
                    (k) => combat.player_equipment[k],
                  ).filter((s): s is EquipmentSlot => Boolean(s && s.Type));

                  return (
                    <div
                      key={combat.event_id}
                      className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-[#17171A]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <AlbionItemIcon
                          itemId={combat.player_weapon ?? ""}
                          quality={combat.player_weapon_quality}
                          size={40}
                          alt={combat.player_weapon ?? "Weapon"}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-[11.5px] font-semibold ${
                                isKill ? "text-emerald-400" : "text-rose-400"
                              }`}
                            >
                              {isKill
                                ? language === "es"
                                  ? "Baja"
                                  : "Kill"
                                : language === "es"
                                  ? "Muerte"
                                  : "Death"}
                            </span>
                            <span className="truncate text-[14px] font-semibold text-[#FAFAFA]">
                              {combat.opponent_name}
                            </span>
                            {combat.opponent_guild && (
                              <span className="truncate text-[12.5px] text-[#8E8E93]">
                                {combat.opponent_alliance
                                  ? `[${combat.opponent_alliance}] `
                                  : ""}
                                {combat.opponent_guild}
                              </span>
                            )}
                          </div>
                          <div className="tabular-nums mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[#8E8E93]">
                            {(() => {
                              const humanTime = formatHumanTimestamp(
                                combat.timestamp,
                                language,
                              );
                              return (
                                <span title={humanTime.exactUtc}>
                                  {humanTime.label}
                                </span>
                              );
                            })()}
                            <span className="text-white/20">·</span>
                            <span className="inline-flex items-center gap-1">
                              <Users className="h-3 w-3" />
                              {combat.participants_count}
                            </span>
                            <span className="text-white/20">·</span>
                            <span>
                              {combat.player_item_power} vs{" "}
                              {combat.opponent_item_power} IP
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-4">
                        {gearSlots.length > 1 && (
                          <div className="hidden items-center gap-1 md:flex">
                            {gearSlots.map((slot, idx) => (
                              <AlbionItemIcon
                                key={`${combat.event_id}-${idx}-${slot.Type}`}
                                itemId={slot.Type}
                                quality={slot.Quality || 1}
                                size={28}
                                alt={slot.Type}
                              />
                            ))}
                          </div>
                        )}
                        <div className="tabular-nums w-24 text-right">
                          <div
                            className={`text-[14px] font-semibold ${
                              isKill ? "text-[#34D399]" : "text-[#F87171]"
                            }`}
                          >
                            {isKill ? "+" : "-"}
                            {formatCompactFame(combat.fame)}
                          </div>
                          <div className="text-[11.5px] text-[#8E8E93]">
                            {language === "es" ? "Fama" : "Fame"}
                          </div>
                        </div>
                      </div>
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
