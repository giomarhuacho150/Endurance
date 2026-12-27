import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Clock,
  Crown,
  Play,
  RefreshCw,
  Search,
  Shield,
  Skull,
  Swords,
  Trophy,
  Users,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { InlineEmptyState, Panel } from "../components/ui";
import {
  formatCompactFame,
  formatHumanTimestamp,
  formatSilver,
} from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  BattleDetail,
  BattleGuildStat,
  BattleNotableKill,
  BattleScope,
  BattleSideSummary,
  BattleSummaryItem,
  Language,
  PlayerProfileSnapshot,
} from "../types/pandora";

interface BattlesViewProps {
  language: Language;
  server: AlbionServer;
  playerSnapshot: PlayerProfileSnapshot | null;
  initialScope?: BattleScope;
  initialBattleId?: number | null;
  onConsumeInitialHint?: () => void;
}

type GuildSortKey = "players" | "kills" | "deaths" | "kd_ratio" | "kill_fame";

const BATTLE_SWITCH_DEBOUNCE_MS = 250;
const RATE_LIMIT_RETRY_MS = 1500;
const MAX_SESSION_CACHE_ENTRIES = 120;

const battleDetailSessionCache = new Map<string, BattleDetail>();
const battleKillsSessionCache = new Map<string, BattleNotableKill[]>();

function cachePut<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_SESSION_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function isRateLimitErrorMessage(raw: unknown): boolean {
  const text = String(raw ?? "").toLowerCase();
  return (
    text.includes("muchas consultas") ||
    text.includes("espera unos segundos") ||
    text.includes("429") ||
    text.includes("rate_limit") ||
    text.includes("too many requests")
  );
}

function formatBattleDuration(secs: number, lang: Language): string {
  const safe = Math.max(0, Math.trunc(secs || 0));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  if (mins < 60) {
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return lang === "es" ? `${hrs}h ${remMins}m` : `${hrs}h ${remMins}m`;
}

function cleanYoutubeSideTerm(side: BattleSideSummary | null): string {
  if (!side) return "";
  const raw =
    side.primary_guild_name.trim() ||
    side.alliance_name?.trim() ||
    side.label.trim();
  return raw.replace(/["<>]/g, "").trim();
}

function buildZvzYoutubeSearchUrl(detail: BattleDetail): string {
  const termA = cleanYoutubeSideTerm(detail.side_a);
  const termB = cleanYoutubeSideTerm(detail.side_b);
  const parts = ['"Albion Online"'];
  if (termA) parts.push(`"${termA}"`);
  if (termB && termB.toLowerCase() !== termA.toLowerCase()) {
    parts.push(`"${termB}"`);
  }
  parts.push("ZvZ");
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(parts.join(" "))}`;
}

function renderStyledEntityLabel(
  rawLabel: string,
  options?: {
    tagClassName?: string;
    nameClassName?: string;
    extraClassName?: string;
  },
) {
  const trimmed = rawLabel.trim();
  const tagCls = options?.tagClassName ?? "font-medium text-zinc-400";
  const nameCls = options?.nameClassName ?? "font-semibold text-zinc-100";
  const extraCls = options?.extraClassName ?? "font-medium text-zinc-500";

  const match = trimmed.match(/^(\[[^\]]+\])\s*(.*)$/);
  const tag = match ? match[1] : null;
  const remainder = match ? match[2] : trimmed;
  const extraMatch = remainder.match(/^(.*?)(\s+\+\d+)$/);
  const guildName = extraMatch ? extraMatch[1] : remainder;
  const extraCount = extraMatch ? extraMatch[2] : null;

  return (
    <>
      {tag && <span className={`${tagCls} mr-1.5`}>{tag}</span>}
      {guildName && <span className={nameCls}>{guildName}</span>}
      {extraCount && <span className={extraCls}>{extraCount}</span>}
    </>
  );
}

function renderStyledMatchupLabel(
  matchupLabel: string,
  options?: {
    tagClassName?: string;
    nameClassName?: string;
    vsClassName?: string;
  },
) {
  const parts = matchupLabel.split(/\s+vs\s+/i);
  if (parts.length < 2) {
    return renderStyledEntityLabel(matchupLabel, options);
  }
  const vsCls = options?.vsClassName ?? "mx-2 font-normal text-zinc-500";
  return (
    <>
      {parts.map((part, idx) => (
        <span key={`${part}-${idx}`}>
          {idx > 0 && <span className={vsCls}>vs</span>}
          {renderStyledEntityLabel(part, options)}
        </span>
      ))}
    </>
  );
}

export function BattlesView({
  language,
  server,
  playerSnapshot,
  initialScope,
  initialBattleId = null,
  onConsumeInitialHint,
}: BattlesViewProps) {
  const isEs = language === "es";
  const playerGuildId = playerSnapshot?.guild_id ?? null;
  const playerGuildName = playerSnapshot?.guild_name ?? null;

  const [scope, setScope] = useState<BattleScope>(() => {
    if (initialScope) return initialScope;
    return playerGuildId ? "guild" : "zvz";
  });
  const [query, setQuery] = useState("");
  const [battles, setBattles] = useState<BattleSummaryItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listWarning, setListWarning] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedBattleId, setSelectedBattleId] = useState<number | null>(
    initialBattleId,
  );
  const [detail, setDetail] = useState<BattleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailStatusBanner, setDetailStatusBanner] = useState<{
    message: string;
    retrying: boolean;
    canRetry: boolean;
  } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [notableKills, setNotableKills] = useState<BattleNotableKill[]>([]);
  const [killsLoading, setKillsLoading] = useState(false);
  const [showAllKills, setShowAllKills] = useState(false);
  const [povCooldown, setPovCooldown] = useState(false);

  const [sortKey, setSortKey] = useState<GuildSortKey>("kill_fame");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [barMetric, setBarMetric] = useState<"fame" | "players">("fame");

  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const killsSeqRef = useRef(0);
  const povLockRef = useRef(false);
  const detailRef = useRef<BattleDetail | null>(null);
  detailRef.current = detail;
  const battlesRef = useRef<BattleSummaryItem[]>([]);
  battlesRef.current = battles;

  // Consume external jump hints (e.g. clicking a guild battle on HomeView)
  useEffect(() => {
    if (initialScope) {
      setScope(initialScope);
    }
    if (initialBattleId) {
      setSelectedBattleId(initialBattleId);
    }
    if (initialScope || initialBattleId) {
      onConsumeInitialHint?.();
    }
  }, [initialScope, initialBattleId, onConsumeInitialHint]);

  const loadBattles = useCallback(async () => {
    const seq = ++listSeqRef.current;
    setListLoading(true);
    setListError(null);
    setListWarning(null);
    try {
      const resp = await api.fetchBattles(
        server,
        scope,
        playerGuildId,
        query.trim() || null,
      );
      if (seq !== listSeqRef.current) return;
      setBattles(resp.battles);
      setListWarning(resp.warning);
      setSelectedBattleId((prev) => {
        if (prev && resp.battles.some((b) => b.id === prev)) return prev;
        if (prev && initialBattleId === prev) return prev;
        return resp.battles[0]?.id ?? null;
      });
    } catch (err) {
      if (seq !== listSeqRef.current) return;
      const errText = String(err);
      if (battlesRef.current.length > 0 && isRateLimitErrorMessage(errText)) {
        setListWarning(
          isEs
            ? "Pausa breve de consultas; mostrando las batallas cargadas."
            : "Brief rate-limit pause; showing loaded battles.",
        );
      } else {
        setBattles([]);
        setListError(errText);
      }
    } finally {
      if (seq === listSeqRef.current) {
        setListLoading(false);
      }
    }
  }, [server, scope, playerGuildId, query, initialBattleId, isEs]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadBattles();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadBattles]);

  // Debounced, session-cached battle detail + notable kills fetcher with non-destructive 429 retry
  useEffect(() => {
    if (!selectedBattleId) {
      setDetail(null);
      setDetailError(null);
      setDetailStatusBanner(null);
      setNotableKills([]);
      setKillsLoading(false);
      setShowAllKills(false);
      return;
    }

    const cacheKey = `${server}:${selectedBattleId}`;
    const cachedDetail = battleDetailSessionCache.get(cacheKey);
    const cachedKills = battleKillsSessionCache.get(cacheKey);

    setShowAllKills(false);
    setDetailError(null);
    setDetailStatusBanner(null);

    // Instant revisit when both detail and killfeed are already in session cache (zero network calls)
    if (cachedDetail && cachedKills) {
      detailSeqRef.current += 1;
      killsSeqRef.current += 1;
      setDetail(cachedDetail);
      setNotableKills(cachedKills);
      setDetailLoading(false);
      setKillsLoading(false);
      return;
    }

    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let killsRetryTimer: ReturnType<typeof setTimeout> | null = null;

    const seq = ++detailSeqRef.current;
    const kSeq = ++killsSeqRef.current;

    const loadNotableKills = async (allowRetry: boolean) => {
      if (cancelled || kSeq !== killsSeqRef.current) return;
      const hit = battleKillsSessionCache.get(cacheKey);
      if (hit) {
        setNotableKills(hit);
        setKillsLoading(false);
        return;
      }
      setKillsLoading(true);
      try {
        const res = await api.fetchBattleNotableKills(server, selectedBattleId);
        if (cancelled || kSeq !== killsSeqRef.current) return;
        cachePut(battleKillsSessionCache, cacheKey, res.kills);
        setNotableKills(res.kills);
        setKillsLoading(false);
      } catch (err) {
        if (cancelled || kSeq !== killsSeqRef.current) return;
        if (allowRetry && isRateLimitErrorMessage(err)) {
          killsRetryTimer = setTimeout(() => {
            void loadNotableKills(false);
          }, RATE_LIMIT_RETRY_MS);
          return;
        }
        setNotableKills([]);
        setKillsLoading(false);
      }
    };

    // If detail is cached, render it immediately and debounce only the killfeed fetch
    if (cachedDetail) {
      setDetail(cachedDetail);
      setDetailLoading(false);
      setKillsLoading(true);
      debounceTimer = setTimeout(() => {
        void loadNotableKills(true);
      }, BATTLE_SWITCH_DEBOUNCE_MS);

      return () => {
        cancelled = true;
        if (debounceTimer) clearTimeout(debounceTimer);
        if (killsRetryTimer) clearTimeout(killsRetryTimer);
      };
    }

    setDetailLoading(true);

    const loadDetail = async (allowRetry: boolean) => {
      if (cancelled || seq !== detailSeqRef.current) return;
      try {
        const res = await api.fetchBattleDetail(server, selectedBattleId);
        if (cancelled || seq !== detailSeqRef.current) return;
        cachePut(battleDetailSessionCache, cacheKey, res);
        setDetail(res);
        setDetailError(null);
        setDetailStatusBanner(null);
        setDetailLoading(false);

        const existingKills = battleKillsSessionCache.get(cacheKey);
        if (existingKills) {
          setNotableKills(existingKills);
          setKillsLoading(false);
        } else {
          setNotableKills([]);
          void loadNotableKills(true);
        }
      } catch (err) {
        if (cancelled || seq !== detailSeqRef.current) return;
        const rateLimited = isRateLimitErrorMessage(err);

        if (rateLimited && allowRetry) {
          // Never wipe the currently displayed battle; show quiet inline status & single 1.5s retry
          setDetailStatusBanner({
            message: isEs
              ? "Consultas muy seguidas en Albion. Reintentando en un instante..."
              : "Albion rate limit reached. Retrying in a moment...",
            retrying: true,
            canRetry: false,
          });
          retryTimer = setTimeout(() => {
            void loadDetail(false);
          }, RATE_LIMIT_RETRY_MS);
          return;
        }

        setDetailLoading(false);
        setKillsLoading(false);

        if (detailRef.current) {
          // Preserve currently visible battle non-destructively instead of blanking the panel
          setDetailStatusBanner({
            message: rateLimited
              ? isEs
                ? "Demasiadas consultas seguidas. Mostrando la batalla anterior."
                : "Too many requests in a row. Showing previous battle."
              : String(err),
            retrying: false,
            canRetry: true,
          });
        } else {
          setDetailError(
            rateLimited
              ? isEs
                ? "Muchas consultas seguidas. Espera unos segundos y reintenta."
                : "Too many requests in a row. Wait a few seconds and retry."
              : String(err),
          );
        }
      }
    };

    debounceTimer = setTimeout(() => {
      void loadDetail(true);
    }, BATTLE_SWITCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (killsRetryTimer) clearTimeout(killsRetryTimer);
    };
  }, [server, selectedBattleId, retryNonce, isEs]);

  async function handleSearchYoutubePov(target: BattleDetail) {
    if (povLockRef.current || povCooldown) return;
    povLockRef.current = true;
    setPovCooldown(true);
    try {
      await api.openExternalUrl(buildZvzYoutubeSearchUrl(target));
    } finally {
      setTimeout(() => {
        povLockRef.current = false;
        setPovCooldown(false);
      }, 2500);
    }
  }

  const sortedGuilds = useMemo<BattleGuildStat[]>(() => {
    if (!detail) return [];
    const copy = [...detail.guilds];
    copy.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av === bv) {
        return b.kill_fame - a.kill_fame;
      }
      return sortDir === "desc" ? bv - av : av - bv;
    });
    return copy;
  }, [detail, sortKey, sortDir]);

  function toggleSort(nextKey: GuildSortKey) {
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(nextKey);
      setSortDir("desc");
    }
  }

  function isPlayerGuild(g: BattleGuildStat): boolean {
    if (playerGuildId && g.guild_id.toLowerCase() === playerGuildId.toLowerCase()) {
      return true;
    }
    if (
      playerGuildName &&
      g.guild_name.toLowerCase() === playerGuildName.toLowerCase()
    ) {
      return true;
    }
    return false;
  }

  const scopeTabs: { id: BattleScope; label: string }[] = [
    { id: "guild", label: isEs ? "Tu gremio" : "Your guild" },
    { id: "zvz", label: isEs ? "Grandes ZvZ" : "Large ZvZ" },
    { id: "recent", label: isEs ? "Recientes" : "Recent" },
  ];

  const sideA = detail?.side_a ?? null;
  const sideB = detail?.side_b ?? null;
  const sideAVal =
    barMetric === "fame" ? (sideA?.kill_fame ?? 0) : (sideA?.players ?? 0);
  const sideBVal =
    barMetric === "fame" ? (sideB?.kill_fame ?? 0) : (sideB?.players ?? 0);
  const sideTotal = sideAVal + sideBVal;
  const sideAPct =
    sideTotal > 0 ? Math.min(92, Math.max(8, Math.round((sideAVal / sideTotal) * 100))) : 50;
  const sideBPct = 100 - sideAPct;

  return (
    <div className="pb-8">
      {/* Edge-to-Edge Master-Detail Tactical Layout */}
      <div className="flex flex-col items-start gap-6 lg:flex-row">
        {/* LEFT COLUMN (360–410px): Scope Tabs + Search + Refresh + Scrollable Battle List */}
        <aside className="flex w-full shrink-0 flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113] lg:sticky lg:top-0 lg:max-h-[calc(100vh-100px)] lg:w-[360px] xl:w-[410px]">
          {/* Scope Tabs, Search & Refresh */}
          <div className="space-y-2.5 border-b border-white/[0.08] bg-[#0D0D10] p-3.5">
            <div className="grid grid-cols-3 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5">
              {scopeTabs.map((tab) => {
                const active = scope === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setScope(tab.id)}
                    className={`rounded px-2 py-1.5 text-[12px] font-semibold transition-colors ${
                      active
                        ? "bg-zinc-100 text-zinc-950"
                        : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-zinc-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    isEs
                      ? "Buscar gremio, alianza o ID..."
                      : "Search guild, alliance or ID..."
                  }
                  className="wl-input w-full rounded-md py-1.5 pr-8 pl-8 text-[12.5px]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={isEs ? "Limpiar búsqueda" : "Clear search"}
                    className="absolute top-2 right-2 text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={listLoading}
                onClick={() => void loadBattles()}
                title={isEs ? "Actualizar batallas" : "Refresh battles"}
                aria-label={isEs ? "Actualizar batallas" : "Refresh battles"}
                className="wl-btn-secondary inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-md"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-zinc-400 ${listLoading ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            {listWarning && (
              <div className="text-[11.5px] text-zinc-400">{listWarning}</div>
            )}
          </div>

          {/* Scrollable List */}
          <div className="flex-1 divide-y divide-white/[0.06] overflow-y-auto">
            {scope === "guild" && !playerGuildId ? (
              <div className="space-y-3 p-5 text-[13px] text-zinc-400">
                <p>
                  {isEs
                    ? "Tu personaje activo no tiene gremio asignado en esta región."
                    : "Your active character has no guild on this region."}
                </p>
                <button
                  type="button"
                  onClick={() => setScope("zvz")}
                  className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
                >
                  {isEs ? "Ver Grandes ZvZ" : "Browse Large ZvZ"}
                </button>
              </div>
            ) : listLoading && battles.length === 0 ? (
              <div className="space-y-2 p-3.5">
                {Array.from({ length: 8 }, (_, i) => (
                  <div
                    key={`bsk-${i}`}
                    className="h-[68px] animate-pulse rounded-lg border border-white/[0.05] bg-[#161619]"
                  />
                ))}
              </div>
            ) : listError ? (
              <div className="space-y-3 p-5 text-[13px] text-zinc-200">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D9535F]" />
                  <span>{listError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadBattles()}
                  className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
                >
                  {isEs ? "Reintentar" : "Retry"}
                </button>
              </div>
            ) : battles.length === 0 ? (
              <InlineEmptyState
                message={
                  query.trim()
                    ? isEs
                      ? "Ninguna batalla coincide con ese gremio o alianza."
                      : "No battles match that guild or alliance."
                    : isEs
                      ? "No hay batallas recientes en este filtro."
                      : "No recent battles in this scope."
                }
                action={
                  query.trim() ? (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="wl-btn-secondary rounded-md px-3 py-1 text-[12px]"
                    >
                      {isEs ? "Limpiar" : "Clear"}
                    </button>
                  ) : undefined
                }
              />
            ) : (
              battles.map((battle) => {
                const selected = battle.id === selectedBattleId;
                const timeInfo = formatHumanTimestamp(
                  battle.start_time,
                  language,
                );
                return (
                  <button
                    key={battle.id}
                    type="button"
                    onClick={() => setSelectedBattleId(battle.id)}
                    className={`relative flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors ${
                      selected ? "bg-[#161619]" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    {selected && (
                      <span
                        aria-hidden="true"
                        className="absolute top-0 bottom-0 left-0 w-[2px] bg-zinc-100"
                      />
                    )}

                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`line-clamp-1 text-[14px] font-semibold tracking-tight ${
                          selected ? "text-white" : "text-zinc-100"
                        }`}
                      >
                        {renderStyledMatchupLabel(battle.matchup_label, {
                          tagClassName: "font-medium text-zinc-400",
                          nameClassName: selected
                            ? "font-semibold text-white"
                            : "font-semibold text-zinc-100",
                          vsClassName: "mx-1.5 font-normal text-zinc-500",
                        })}
                      </span>
                      <span
                        title={timeInfo.exactUtc}
                        className="tabular-nums shrink-0 text-[11px] text-zinc-500"
                      >
                        {timeInfo.label}
                      </span>
                    </div>

                    <div className="tabular-nums flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-zinc-400">
                      <span className="inline-flex items-center gap-1 text-zinc-200">
                        <Users className="h-3 w-3 text-zinc-500" />
                        {battle.total_players}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Swords className="h-3 w-3 text-zinc-500" />
                        {battle.total_kills} {isEs ? "bajas" : "kills"}
                      </span>
                      <span className="font-semibold text-[#D4B475]">
                        {formatCompactFame(battle.total_fame)}{" "}
                        {isEs ? "fama" : "fame"}
                      </span>
                      {battle.other_sides_count > 0 && (
                        <span className="text-zinc-500">
                          +{battle.other_sides_count}{" "}
                          {isEs ? "bandos" : "sides"}
                        </span>
                      )}
                      {battle.contains_player_guild && (
                        <span className="rounded border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-zinc-200">
                          {isEs ? "Tu gremio" : "Your guild"}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* RIGHT WORKSPACE (flex-1): Prominent Hero + Wide 2-Column Tactical Grid */}
        <div className="min-w-0 flex-1 space-y-6">
          {/* Quiet non-destructive inline status banner when rate-limited or retrying */}
          {detailStatusBanner && (
            <div
              role="status"
              className="wl-animate-fade flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D4B475]/25 bg-[#161619] px-4 py-2.5 text-[12.5px] text-zinc-200"
            >
              <div className="flex items-center gap-2.5">
                {detailStatusBanner.retrying ? (
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D4B475]" />
                ) : (
                  <Clock className="h-3.5 w-3.5 shrink-0 text-[#D4B475]" />
                )}
                <span>{detailStatusBanner.message}</span>
              </div>
              {detailStatusBanner.canRetry && (
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]"
                >
                  <RefreshCw className="h-3 w-3 text-zinc-400" />
                  <span>{isEs ? "Reintentar" : "Retry"}</span>
                </button>
              )}
            </div>
          )}

          {!selectedBattleId ? (
            <Panel className="flex min-h-[380px] flex-col items-center justify-center gap-2 p-8 text-center">
              <Shield className="h-8 w-8 text-zinc-700" />
              <div className="text-[14.5px] font-medium text-zinc-300">
                {isEs
                  ? "Selecciona una batalla para analizar el enfrentamiento"
                  : "Select a battle to inspect the breakdown"}
              </div>
              <p className="max-w-md text-[12.5px] text-zinc-500">
                {isEs
                  ? "Verás la comparativa frente a frente, tabla de gremios ordenable, MVPs y bajas destacadas."
                  : "View head-to-head comparison, sortable guild table, MVPs, and notable kills."}
              </p>
            </Panel>
          ) : !detail && detailLoading ? (
            <div className="space-y-5">
              <div className="h-44 animate-pulse rounded-lg border border-white/[0.06] bg-[#111113]" />
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                <div className="h-80 animate-pulse rounded-lg border border-white/[0.06] bg-[#111113]" />
                <div className="h-80 animate-pulse rounded-lg border border-white/[0.06] bg-[#111113]" />
              </div>
            </div>
          ) : !detail && detailError ? (
            <Panel className="space-y-3 p-6">
              <div className="flex items-center gap-2 text-[13.5px] text-zinc-200">
                <AlertCircle className="h-4 w-4 text-[#D9535F]" />
                <span>{detailError}</span>
              </div>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
              >
                {isEs ? "Reintentar" : "Retry"}
              </button>
            </Panel>
          ) : detail ? (
            <div
              className={`space-y-6 transition-opacity duration-150 ${
                detailLoading && detail.id !== selectedBattleId
                  ? "opacity-75"
                  : "opacity-100"
              }`}
            >
              {/* PROMINENT BATTLE HERO (Unboxed Clean Top Header + Frente a Frente) */}
              <section className="wl-animate-card border-b border-white/[0.08] pb-6">
                <div className="flex flex-col justify-between gap-6 xl:flex-row xl:items-end">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2.5 text-[12px] text-zinc-400">
                      <span className="code-mono text-zinc-400">
                        #{detail.id}
                      </span>
                      {detailLoading && detail.id !== selectedBattleId && (
                        <span className="inline-flex items-center gap-1.5 rounded border border-white/[0.09] bg-[#161619] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                          <RefreshCw className="h-3 w-3 animate-spin text-zinc-400" />
                          <span>
                            {isEs ? "Cargando batalla..." : "Loading battle..."}
                          </span>
                        </span>
                      )}
                      <span className="text-zinc-600">·</span>
                      <span
                        title={
                          formatHumanTimestamp(detail.start_time, language)
                            .exactUtc
                        }
                      >
                        {
                          formatHumanTimestamp(detail.start_time, language)
                            .label
                        }
                      </span>
                      {detail.duration_secs > 0 && (
                        <>
                          <span className="text-zinc-600">·</span>
                          <span className="tabular-nums inline-flex items-center gap-1">
                            <Clock className="h-3 w-3 text-zinc-500" />
                            {formatBattleDuration(
                              detail.duration_secs,
                              language,
                            )}
                          </span>
                        </>
                      )}
                      {detail.total_players >= 40 && (
                        <button
                          type="button"
                          disabled={povCooldown}
                          onClick={() => void handleSearchYoutubePov(detail)}
                          className="wl-btn-secondary ml-1 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px]"
                        >
                          <Play className="h-3 w-3 text-zinc-400" />
                          <span>
                            {povCooldown
                              ? isEs
                                ? "Abriendo..."
                                : "Opening..."
                              : isEs
                                ? "Buscar POV en YouTube"
                                : "Search YouTube POV"}
                          </span>
                        </button>
                      )}
                    </div>

                    <h2 className="font-display text-2xl font-semibold leading-tight tracking-tight text-white xl:text-[30px]">
                      {renderStyledMatchupLabel(detail.matchup_label, {
                        tagClassName:
                          "font-medium text-zinc-400 text-[0.82em] tracking-normal",
                        nameClassName: "font-semibold text-white",
                        vsClassName:
                          "mx-2.5 text-[0.72em] font-normal text-zinc-500",
                      })}
                    </h2>
                  </div>

                  {/* Side-by-side Large Unboxed Battle Totals */}
                  <div className="flex shrink-0 flex-wrap items-end gap-0 sm:divide-x sm:divide-white/[0.10]">
                    <div className="pr-6 xl:pr-8">
                      <div className="text-[12px] font-medium text-zinc-400">
                        {isEs ? "Jugadores" : "Players"}
                      </div>
                      <div className="font-display tabular-nums mt-1 text-2xl font-semibold leading-none tracking-[-0.02em] text-white xl:text-3xl">
                        {detail.total_players}
                      </div>
                    </div>
                    <div className="px-6 xl:px-8">
                      <div className="text-[12px] font-medium text-zinc-400">
                        {isEs ? "Bajas" : "Kills"}
                      </div>
                      <div className="font-display tabular-nums mt-1 text-2xl font-semibold leading-none tracking-[-0.02em] text-white xl:text-3xl">
                        {detail.total_kills}
                      </div>
                    </div>
                    <div className="pl-6 xl:pl-8">
                      <div className="text-[12px] font-medium text-zinc-400">
                        {isEs ? "Fama total" : "Total fame"}
                      </div>
                      <div className="font-display tabular-nums mt-1 text-2xl font-semibold leading-none tracking-[-0.02em] text-[#D4B475] xl:text-3xl">
                        {formatCompactFame(detail.total_fame)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Head-to-Head Tug-of-War Bar (Side A vs Side B) */}
                {sideA && sideB && (
                  <div className="mt-6 space-y-3 border-t border-white/[0.08] pt-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold tracking-tight text-zinc-400">
                        {isEs ? "Frente a frente" : "Head-to-head"}
                      </span>

                      <div className="inline-flex rounded-md border border-white/[0.08] bg-[#111113] p-0.5 text-[11.5px]">
                        <button
                          type="button"
                          onClick={() => setBarMetric("fame")}
                          className={`rounded px-2.5 py-0.5 font-semibold transition-colors ${
                            barMetric === "fame"
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {isEs ? "Fama" : "Fame"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setBarMetric("players")}
                          className={`rounded px-2.5 py-0.5 font-semibold transition-colors ${
                            barMetric === "players"
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {isEs ? "Jugadores" : "Players"}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-6">
                      {/* Side A */}
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-zinc-200" />
                          <span className="font-display truncate text-base font-semibold tracking-tight text-zinc-100 xl:text-lg">
                            {renderStyledEntityLabel(sideA.label, {
                              tagClassName:
                                "font-medium text-zinc-400 text-[0.88em]",
                              nameClassName: "font-semibold text-white",
                            })}
                          </span>
                        </div>
                        <div className="tabular-nums flex flex-wrap items-center gap-x-3.5 gap-y-0.5 text-[12.5px] text-zinc-400">
                          <span className="text-zinc-200">
                            {sideA.players} {isEs ? "jug." : "pl."}
                          </span>
                          <span className="font-medium text-zinc-100">
                            {sideA.kills}K
                          </span>
                          <span className="text-zinc-400">
                            {sideA.deaths}D
                          </span>
                          <span className="font-semibold text-[#D4B475]">
                            {formatCompactFame(sideA.kill_fame)}
                          </span>
                        </div>
                      </div>

                      {/* Side B */}
                      <div className="min-w-0 space-y-1 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <span className="font-display truncate text-base font-semibold tracking-tight text-zinc-100 xl:text-lg">
                            {renderStyledEntityLabel(sideB.label, {
                              tagClassName:
                                "font-medium text-zinc-400 text-[0.88em]",
                              nameClassName: "font-semibold text-white",
                            })}
                          </span>
                          <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-zinc-600" />
                        </div>
                        <div className="tabular-nums flex flex-wrap items-center justify-end gap-x-3.5 gap-y-0.5 text-[12.5px] text-zinc-400">
                          <span className="font-semibold text-[#D4B475]">
                            {formatCompactFame(sideB.kill_fame)}
                          </span>
                          <span className="text-zinc-400">
                            {sideB.deaths}D
                          </span>
                          <span className="font-medium text-zinc-100">
                            {sideB.kills}K
                          </span>
                          <span className="text-zinc-200">
                            {sideB.players} {isEs ? "jug." : "pl."}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Horizontal Tug-of-War Split Bar */}
                    <div className="space-y-1.5">
                      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[#161619]">
                        <div
                          className="wl-bar-smooth h-full bg-zinc-200"
                          style={{ width: `${sideAPct}%` }}
                        />
                        <div className="w-[2px] shrink-0 bg-[#09090B]" />
                        <div
                          className="wl-bar-smooth h-full bg-zinc-600"
                          style={{ width: `${sideBPct}%` }}
                        />
                      </div>
                      <div className="tabular-nums flex items-center justify-between text-[11.5px] text-zinc-500">
                        <span>{sideAPct}%</span>
                        {detail.other_sides_count > 0 && (
                          <span>
                            +{detail.other_sides_count}{" "}
                            {isEs
                              ? "bandos adicionales en la batalla"
                              : "additional sides in battle"}
                          </span>
                        )}
                        <span>{sideBPct}%</span>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* WIDE 2-COLUMN TACTICAL GRID BELOW HERO */}
              <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                {/* LEFT TACTICAL COLUMN: Spacious Guilds & Alliances Sortable Table */}
                <Panel className="min-w-0 overflow-hidden">
                  <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
                    <h4 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                      {isEs ? "Gremios y alianzas" : "Guilds & alliances"}
                    </h4>
                    <span className="tabular-nums text-[12px] text-zinc-500">
                      {sortedGuilds.length} {isEs ? "gremios" : "guilds"}
                    </span>
                  </div>

                  {sortedGuilds.length === 0 ? (
                    <InlineEmptyState
                      message={
                        isEs
                          ? "Sin desglose de gremios disponible."
                          : "No guild breakdown available."
                      }
                    />
                  ) : (
                    <div className="max-h-[680px] overflow-x-auto overflow-y-auto">
                      <table className="w-full text-left text-[13px]">
                        <thead className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#0D0D10] text-[11.5px] font-semibold text-zinc-400">
                          <tr>
                            <th className="px-5 py-3">
                              {isEs ? "Gremio / Alianza" : "Guild / Alliance"}
                            </th>
                            {(
                              [
                                ["players", isEs ? "Jugadores" : "Players"],
                                ["kills", isEs ? "Bajas" : "Kills"],
                                ["deaths", isEs ? "Muertes" : "Deaths"],
                                ["kd_ratio", "K/D"],
                                ["kill_fame", isEs ? "Fama" : "Fame"],
                              ] as const
                            ).map(([key, label]) => {
                              const active = sortKey === key;
                              return (
                                <th
                                  key={key}
                                  className="whitespace-nowrap px-3.5 py-3 text-right last:pr-5"
                                >
                                  <button
                                    type="button"
                                    onClick={() => toggleSort(key)}
                                    className={`inline-flex items-center gap-1 transition-colors ${
                                      active
                                        ? "text-zinc-100"
                                        : "text-zinc-400 hover:text-zinc-200"
                                    }`}
                                  >
                                    <span>{label}</span>
                                    {active &&
                                      (sortDir === "desc" ? (
                                        <ArrowDown className="h-3 w-3" />
                                      ) : (
                                        <ArrowUp className="h-3 w-3" />
                                      ))}
                                  </button>
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                          {sortedGuilds.map((g) => {
                            const ownGuild = isPlayerGuild(g);
                            return (
                              <tr
                                key={`${g.guild_id}-${g.guild_name}`}
                                className={`transition-colors ${
                                  ownGuild
                                    ? "bg-white/[0.06]"
                                    : "hover:bg-white/[0.025]"
                                }`}
                              >
                                <td className="relative px-5 py-3.5">
                                  {ownGuild && (
                                    <span
                                      aria-hidden="true"
                                      className="absolute top-0 bottom-0 left-0 w-[2px] bg-zinc-100"
                                    />
                                  )}
                                  <div className="flex items-center gap-2">
                                    <span className="text-[15px] font-semibold text-zinc-100">
                                      {g.guild_name}
                                    </span>
                                    {g.alliance_name && (
                                      <span className="shrink-0 text-[12.5px] font-medium text-zinc-400">
                                        [{g.alliance_name}]
                                      </span>
                                    )}
                                    {ownGuild && (
                                      <span className="shrink-0 text-[11.5px] font-semibold text-zinc-300">
                                        · {isEs ? "Tú" : "You"}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="tabular-nums whitespace-nowrap px-3.5 py-3.5 text-right text-zinc-300">
                                  {g.players}
                                </td>
                                <td className="tabular-nums whitespace-nowrap px-3.5 py-3.5 text-right font-semibold text-zinc-100">
                                  {g.kills}
                                </td>
                                <td className="tabular-nums whitespace-nowrap px-3.5 py-3.5 text-right text-zinc-400">
                                  {g.deaths}
                                </td>
                                <td className="tabular-nums whitespace-nowrap px-3.5 py-3.5 text-right font-medium text-zinc-200">
                                  {g.kd_ratio.toFixed(2)}
                                </td>
                                <td
                                  title={formatSilver(g.kill_fame, language)}
                                  className="tabular-nums whitespace-nowrap py-3.5 pr-5 pl-3.5 text-right font-semibold text-[#D4B475]"
                                >
                                  {formatCompactFame(g.kill_fame)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>

                {/* RIGHT TACTICAL COLUMN: MVPs + Bajas destacadas (Killfeed) */}
                <div className="min-w-0 space-y-5">
                  {/* MVPs / Jugadores destacados */}
                  {(detail.top_killers.length > 0 ||
                    detail.top_fame.length > 0) && (
                    <Panel className="grid grid-cols-1 divide-y divide-white/[0.08] overflow-hidden md:grid-cols-2 md:divide-x md:divide-y-0">
                      {/* Top Killers */}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 border-b border-white/[0.08] px-4 py-3">
                          <Crown className="h-3.5 w-3.5 text-zinc-400" />
                          <h4 className="text-[13.5px] font-semibold text-zinc-100">
                            {isEs ? "MVPs · Más bajas" : "MVPs · Top killers"}
                          </h4>
                        </div>
                        <div className="divide-y divide-white/[0.06]">
                          {detail.top_killers.map((p, idx) => (
                            <div
                              key={`tk-${p.id}-${idx}`}
                              className="flex items-center justify-between gap-2.5 px-4 py-2.5"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span
                                  className={`tabular-nums w-4 text-center text-[11.5px] font-semibold ${
                                    idx === 0
                                      ? "text-zinc-100"
                                      : "text-zinc-500"
                                  }`}
                                >
                                  {idx + 1}
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate text-[13px] font-semibold text-zinc-100">
                                    {p.name}
                                  </div>
                                  {(p.guild_name || p.alliance_name) && (
                                    <div className="truncate text-[11px] text-zinc-500">
                                      {p.alliance_name
                                        ? `[${p.alliance_name}] `
                                        : ""}
                                      {p.guild_name ?? ""}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="tabular-nums shrink-0 text-right">
                                <div className="font-display inline-flex items-center gap-1 text-[13.5px] font-semibold text-zinc-100">
                                  <Skull className="h-3 w-3 text-zinc-400" />
                                  <span>{p.kills}</span>
                                </div>
                                <div className="text-[11px] text-zinc-500">
                                  {formatCompactFame(p.kill_fame)}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Top Kill Fame */}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 border-b border-white/[0.08] px-4 py-3">
                          <Trophy className="h-3.5 w-3.5 text-zinc-400" />
                          <h4 className="text-[13.5px] font-semibold text-zinc-100">
                            {isEs
                              ? "MVPs · Mayor fama"
                              : "MVPs · Top kill fame"}
                          </h4>
                        </div>
                        <div className="divide-y divide-white/[0.06]">
                          {detail.top_fame.map((p, idx) => (
                            <div
                              key={`tf-${p.id}-${idx}`}
                              className="flex items-center justify-between gap-2.5 px-4 py-2.5"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span
                                  className={`tabular-nums w-4 text-center text-[11.5px] font-semibold ${
                                    idx === 0
                                      ? "text-zinc-100"
                                      : "text-zinc-500"
                                  }`}
                                >
                                  {idx + 1}
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate text-[13px] font-semibold text-zinc-100">
                                    {p.name}
                                  </div>
                                  {(p.guild_name || p.alliance_name) && (
                                    <div className="truncate text-[11px] text-zinc-500">
                                      {p.alliance_name
                                        ? `[${p.alliance_name}] `
                                        : ""}
                                      {p.guild_name ?? ""}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="tabular-nums shrink-0 text-right">
                                <div className="font-display text-[13.5px] font-semibold text-[#D4B475]">
                                  {formatCompactFame(p.kill_fame)}
                                </div>
                                <div className="text-[11px] text-zinc-500">
                                  {p.kills}K / {p.deaths}D
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </Panel>
                  )}

                  {/* Tactical Killfeed: Bajas destacadas */}
                  <Panel className="overflow-hidden">
                    <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Swords className="h-3.5 w-3.5 text-zinc-400" />
                        <h4 className="text-[14px] font-semibold tracking-tight text-zinc-100">
                          {isEs ? "Bajas destacadas" : "Notable kills"}
                        </h4>
                      </div>
                      <span className="tabular-nums text-[11.5px] text-zinc-500">
                        {killsLoading
                          ? isEs
                            ? "Cargando..."
                            : "Loading..."
                          : `${notableKills.length} ${isEs ? "bajas" : "kills"}`}
                      </span>
                    </div>

                    {killsLoading && notableKills.length === 0 ? (
                      <div className="space-y-2 p-4">
                        {Array.from({ length: 4 }, (_, i) => (
                          <div
                            key={`ksk-${i}`}
                            className="h-12 animate-pulse rounded-md bg-[#161619]"
                          />
                        ))}
                      </div>
                    ) : notableKills.length === 0 ? (
                      <InlineEmptyState
                        message={
                          isEs
                            ? "Sin eventos de bajas disponibles para esta batalla."
                            : "No kill events available for this battle."
                        }
                      />
                    ) : (
                      <>
                        <div className="max-h-[460px] divide-y divide-white/[0.06] overflow-y-auto">
                          {(showAllKills
                            ? notableKills
                            : notableKills.slice(0, 8)
                          ).map((ev) => (
                            <div
                              key={ev.event_id}
                              className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.02]"
                            >
                              {/* Killer -> Victim with real weapon icons & IP */}
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                <AlbionItemIcon
                                  itemId={ev.killer_weapon ?? ""}
                                  quality={ev.killer_weapon_quality}
                                  size={28}
                                  alt={ev.killer_name}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 text-[12.5px]">
                                    <span className="truncate font-semibold text-zinc-100">
                                      {ev.killer_name}
                                    </span>
                                    {ev.killer_ip > 0 && (
                                      <span className="tabular-nums shrink-0 text-[10.5px] text-zinc-500">
                                        {ev.killer_ip}
                                      </span>
                                    )}
                                  </div>
                                  {ev.killer_guild && (
                                    <div className="truncate text-[11px] text-zinc-500">
                                      {ev.killer_alliance
                                        ? `[${ev.killer_alliance}] `
                                        : ""}
                                      {ev.killer_guild}
                                    </div>
                                  )}
                                </div>

                                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />

                                <AlbionItemIcon
                                  itemId={ev.victim_weapon ?? ""}
                                  quality={ev.victim_weapon_quality}
                                  size={28}
                                  alt={ev.victim_name}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 text-[12.5px]">
                                    <span className="truncate font-medium text-zinc-300">
                                      {ev.victim_name}
                                    </span>
                                    {ev.victim_ip > 0 && (
                                      <span className="tabular-nums shrink-0 text-[10.5px] text-zinc-500">
                                        {ev.victim_ip}
                                      </span>
                                    )}
                                  </div>
                                  {ev.victim_guild && (
                                    <div className="truncate text-[11px] text-zinc-500">
                                      {ev.victim_alliance
                                        ? `[${ev.victim_alliance}] `
                                        : ""}
                                      {ev.victim_guild}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Kill Fame + Participants */}
                              <div className="tabular-nums shrink-0 text-right">
                                <div
                                  title={formatSilver(ev.kill_fame, language)}
                                  className="font-display text-[13px] font-semibold text-[#D4B475]"
                                >
                                  {formatCompactFame(ev.kill_fame)}
                                </div>
                                <div className="text-[11px] text-zinc-500">
                                  {ev.participants} {isEs ? "jug." : "pl."}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>

                        {notableKills.length > 8 && (
                          <div className="border-t border-white/[0.07] px-4 py-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => setShowAllKills((prev) => !prev)}
                              className="wl-btn-secondary rounded-md px-3 py-1 text-[12px]"
                            >
                              {showAllKills
                                ? isEs
                                  ? "Mostrar menos"
                                  : "Show less"
                                : isEs
                                  ? `Ver todas (${notableKills.length})`
                                  : `Show all (${notableKills.length})`}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </Panel>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
