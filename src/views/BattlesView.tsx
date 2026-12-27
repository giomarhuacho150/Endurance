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
import {
  GuildCrest,
  resolveClashCrestPair,
} from "../components/GuildCrest";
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
  const povTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detailRef = useRef<BattleDetail | null>(null);
  detailRef.current = detail;
  const battlesRef = useRef<BattleSummaryItem[]>([]);
  battlesRef.current = battles;

  useEffect(() => {
    return () => {
      if (povTimerRef.current) clearTimeout(povTimerRef.current);
    };
  }, []);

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
    }, 80);
    return () => clearTimeout(timer);
  }, [loadBattles]);

  // Auto-select the first available battle immediately so we never flash an empty state
  const effectiveBattleId = selectedBattleId ?? battles[0]?.id ?? null;

  // Clear stale detail only once a list load finishes with zero battles
  useEffect(() => {
    if (!effectiveBattleId && !listLoading) {
      setDetail(null);
      setDetailError(null);
      setDetailStatusBanner(null);
      setNotableKills([]);
      setKillsLoading(false);
      setShowAllKills(false);
    }
  }, [effectiveBattleId, listLoading]);

  // Debounced, session-cached battle detail + notable kills fetcher with non-destructive 429 retry
  // Initial load fires immediately (0ms) so entering Batallas feels instant.
  useEffect(() => {
    if (!effectiveBattleId) {
      return;
    }

    const cacheKey = `${server}:${effectiveBattleId}`;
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
        const res = await api.fetchBattleNotableKills(
          server,
          effectiveBattleId,
        );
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
        const res = await api.fetchBattleDetail(server, effectiveBattleId);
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

    const delayMs = detailRef.current ? BATTLE_SWITCH_DEBOUNCE_MS : 0;
    if (delayMs === 0) {
      void loadDetail(true);
    } else {
      debounceTimer = setTimeout(() => {
        void loadDetail(true);
      }, delayMs);
    }

    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (killsRetryTimer) clearTimeout(killsRetryTimer);
    };
  }, [server, effectiveBattleId, retryNonce, isEs]);

  async function handleSearchYoutubePov(target: BattleDetail) {
    if (povLockRef.current || povCooldown) return;
    povLockRef.current = true;
    setPovCooldown(true);
    try {
      await api.openExternalUrl(buildZvzYoutubeSearchUrl(target));
    } finally {
      if (povTimerRef.current) clearTimeout(povTimerRef.current);
      povTimerRef.current = setTimeout(() => {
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
    sideTotal > 0
      ? Math.min(92, Math.max(8, Math.round((sideAVal / sideTotal) * 100)))
      : 50;
  const sideBPct = 100 - sideAPct;
  const sideALeading = sideAVal > sideBVal;
  const sideBLeading = sideBVal > sideAVal;

  const clashCrests = useMemo(() => {
    if (!sideA || !sideB) return null;
    return resolveClashCrestPair(
      sideA.primary_guild_name || sideA.label,
      sideA.alliance_name,
      sideB.primary_guild_name || sideB.label,
      sideB.alliance_name,
    );
  }, [sideA, sideB]);

  const showDetailSkeleton =
    !detail &&
    ((listLoading && !listError) || (effectiveBattleId !== null && !detailError));

  return (
    <div className="pb-8">
      {/* Edge-to-Edge Master-Detail Tactical Layout */}
      <div className="flex flex-col items-start gap-6 lg:flex-row">
        {/* LEFT COLUMN (360–410px): Scope Tabs + Search + Refresh + Scrollable Battle List */}
        <aside className="flex w-full shrink-0 flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]/84 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_10px_28px_rgba(0,0,0,0.4)] lg:sticky lg:top-0 lg:max-h-[calc(100vh-100px)] lg:w-[360px] xl:w-[410px]">
          {/* Scope Tabs, Search & Refresh */}
          <div className="space-y-2.5 border-b border-white/[0.08] bg-[#0D0D10]/75 p-3.5">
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
                const selected = battle.id === effectiveBattleId;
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
                      selected ? "bg-[#161619]/95" : "hover:bg-white/[0.03]"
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

                    <div className="tabular-nums flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-zinc-400">
                      <span className="inline-flex items-center gap-1 text-zinc-200">
                        <Users className="h-3 w-3 text-zinc-500" />
                        {battle.total_players}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Swords className="h-3 w-3 text-zinc-500" />
                        {battle.total_kills} {isEs ? "bajas" : "kills"}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="font-semibold text-[#D4B475]">
                        {formatCompactFame(battle.total_fame)}{" "}
                        {isEs ? "fama" : "fame"}
                      </span>
                      {battle.other_sides_count > 0 && (
                        <span className="text-zinc-500">
                          +{battle.other_sides_count}
                        </span>
                      )}
                      {battle.contains_player_guild && scope !== "guild" && (
                        <span className="font-medium text-zinc-200">
                          · {isEs ? "Tu gremio" : "Your guild"}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* RIGHT WORKSPACE (flex-1): Unified Clash Hero + Wide 2-Column Tactical Grid */}
        <div className="min-w-0 flex-1 space-y-6">
          {/* Quiet non-destructive inline status banner when rate-limited or retrying */}
          {detailStatusBanner && (
            <div
              role="status"
              className="wl-animate-fade flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D4B475]/25 bg-[#161619]/92 px-4 py-2.5 text-[12.5px] text-zinc-200"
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

          {showDetailSkeleton ? (
            <div className="space-y-6">
              {/* Unified Clash Hero Skeleton */}
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]/84 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <div className="flex items-center justify-between border-b border-white/[0.07] bg-[#0D0D10]/60 px-5 py-3">
                  <div className="h-4 w-44 animate-pulse rounded bg-white/[0.06]" />
                  <div className="h-4 w-56 animate-pulse rounded bg-white/[0.06]" />
                  <div className="h-6 w-28 animate-pulse rounded bg-white/[0.06]" />
                </div>
                <div className="space-y-5 p-6">
                  <div className="flex items-center justify-between gap-6">
                    <div className="flex items-center gap-3.5">
                      <div className="h-12 w-11 animate-pulse rounded-lg bg-white/[0.06]" />
                      <div className="space-y-2">
                        <div className="h-6 w-48 animate-pulse rounded bg-white/[0.07]" />
                        <div className="h-3.5 w-36 animate-pulse rounded bg-white/[0.05]" />
                      </div>
                    </div>
                    <div className="flex items-center gap-3.5">
                      <div className="space-y-2 text-right">
                        <div className="ml-auto h-6 w-48 animate-pulse rounded bg-white/[0.07]" />
                        <div className="ml-auto h-3.5 w-36 animate-pulse rounded bg-white/[0.05]" />
                      </div>
                      <div className="h-12 w-11 animate-pulse rounded-lg bg-white/[0.06]" />
                    </div>
                  </div>
                  <div className="h-3.5 w-full animate-pulse rounded-full bg-white/[0.06]" />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                <div className="h-80 animate-pulse rounded-lg border border-white/[0.07] bg-[#111113]/84" />
                <div className="h-80 animate-pulse rounded-lg border border-white/[0.07] bg-[#111113]/84" />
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
          ) : !detail ? (
            <Panel className="flex min-h-[260px] flex-col items-center justify-center gap-2 p-8 text-center">
              <Shield className="h-7 w-7 text-zinc-600" />
              <div className="text-[14.5px] font-medium text-zinc-300">
                {query.trim()
                  ? isEs
                    ? "Ninguna batalla coincide con esa búsqueda"
                    : "No battles match that search"
                  : scope === "guild" && !playerGuildId
                    ? isEs
                      ? "Tu personaje activo no tiene gremio asignado"
                      : "Your active character has no guild assigned"
                    : isEs
                      ? "No hay batallas recientes en este filtro"
                      : "No recent battles in this filter"}
              </div>
              {scope === "guild" && !playerGuildId && (
                <button
                  type="button"
                  onClick={() => setScope("zvz")}
                  className="wl-btn-secondary mt-2 rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  {isEs ? "Explorar Grandes ZvZ" : "Browse Large ZvZ"}
                </button>
              )}
            </Panel>
          ) : (
            <div
              className={`space-y-6 transition-opacity duration-150 ${
                detailLoading && detail.id !== effectiveBattleId
                  ? "opacity-75"
                  : "opacity-100"
              }`}
            >
              {/* UNIFIED "LESS IS MORE" CLASH HEADER (Zero Duplication) */}
              <section className="wl-animate-card overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]/84 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_12px_32px_rgba(0,0,0,0.42)]">
                {/* Top Metadata & Controls Bar */}
                <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5 border-b border-white/[0.07] bg-[#0D0D10]/65 px-5 py-3 xl:px-6">
                  {/* Left: ID, Timestamp & Duration */}
                  <div className="tabular-nums flex flex-wrap items-center gap-2 text-[12px] text-zinc-400">
                    <span className="code-mono font-medium text-zinc-300">
                      #{detail.id}
                    </span>
                    {detailLoading && detail.id !== effectiveBattleId && (
                      <RefreshCw className="h-3 w-3 animate-spin text-zinc-400" />
                    )}
                    <span className="text-zinc-600">·</span>
                    <span
                      title={
                        formatHumanTimestamp(detail.start_time, language)
                          .exactUtc
                      }
                      className="text-zinc-300"
                    >
                      {formatHumanTimestamp(detail.start_time, language).label}
                    </span>
                    {detail.duration_secs > 0 && (
                      <>
                        <span className="text-zinc-600">·</span>
                        <span className="inline-flex items-center gap-1 text-zinc-400">
                          <Clock className="h-3 w-3 text-zinc-500" />
                          {formatBattleDuration(detail.duration_secs, language)}
                        </span>
                      </>
                    )}
                  </div>

                  {/* Center: Battle Totals */}
                  <div className="tabular-nums flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
                    <span className="text-zinc-400">
                      <strong className="font-display font-semibold text-zinc-100">
                        {detail.total_players}
                      </strong>{" "}
                      {isEs ? "jugadores" : "players"}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="text-zinc-400">
                      <strong className="font-display font-semibold text-zinc-100">
                        {detail.total_kills}
                      </strong>{" "}
                      {isEs ? "bajas" : "kills"}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span
                      title={formatSilver(detail.total_fame, language)}
                      className="text-zinc-400"
                    >
                      <strong className="font-display font-bold text-[#D4B475]">
                        {formatCompactFame(detail.total_fame)}
                      </strong>{" "}
                      {isEs ? "fama total" : "total fame"}
                    </span>
                  </div>

                  {/* Right: YouTube POV + Metric Toggle */}
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.total_players >= 40 && (
                      <button
                        type="button"
                        disabled={povCooldown}
                        onClick={() => void handleSearchYoutubePov(detail)}
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px]"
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

                    {sideA && sideB && (
                      <div className="inline-flex rounded-md border border-white/[0.08] bg-[#09090B]/90 p-0.5 text-[11.5px]">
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
                    )}
                  </div>
                </div>

                {/* Face-Off Body */}
                <div className="px-5 py-5 xl:px-6 xl:py-6">
                  {sideA && sideB && clashCrests ? (
                    <div className="space-y-5">
                      {/* Leading Faction 1 vs Leading Faction 2 (Displayed ONCE) */}
                      <div className="grid grid-cols-1 items-center gap-5 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                        {/* Left Side */}
                        <div className="flex min-w-0 items-center gap-3.5 xl:gap-4">
                          <GuildCrest
                            name={sideA.primary_guild_name || sideA.label}
                            allianceTag={sideA.alliance_name}
                            paletteOverride={clashCrests.left.palette}
                            size={48}
                          />
                          <div className="min-w-0 flex-1">
                            {sideALeading && (
                              <div
                                className={`mb-1 inline-flex items-center gap-1 text-[11.5px] font-semibold leading-none tracking-tight ${
                                  barMetric === "fame"
                                    ? "text-[#52B788]"
                                    : "text-zinc-300"
                                }`}
                              >
                                {barMetric === "fame" ? (
                                  <Trophy className="h-3 w-3" />
                                ) : (
                                  <Users className="h-3 w-3 text-zinc-400" />
                                )}
                                <span>
                                  {barMetric === "fame"
                                    ? isEs
                                      ? "Victoria"
                                      : "Victory"
                                    : isEs
                                      ? "Mayoría"
                                      : "Leading"}
                                </span>
                              </div>
                            )}

                            <h2
                              title={sideA.label}
                              className="font-display truncate text-xl font-bold leading-tight tracking-[-0.02em] text-white xl:text-[24px]"
                            >
                              {renderStyledEntityLabel(sideA.label, {
                                tagClassName:
                                  "font-medium text-zinc-400 text-[0.82em] tracking-normal",
                                nameClassName: "font-bold text-white",
                                extraClassName:
                                  "font-medium text-zinc-500 text-[0.78em]",
                              })}
                            </h2>

                            <div className="tabular-nums mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-zinc-400">
                              <span className="font-medium text-zinc-200">
                                {sideA.players} {isEs ? "jug." : "pl."}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span className="font-medium text-zinc-200">
                                {sideA.kills} {isEs ? "bajas" : "kills"}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span>
                                {sideA.deaths} {isEs ? "muertes" : "deaths"}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span
                                title={formatSilver(sideA.kill_fame, language)}
                                className="font-semibold text-[#D4B475]"
                              >
                                {formatCompactFame(sideA.kill_fame)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Center VS */}
                        <div className="hidden items-center justify-center px-1 md:flex">
                          <span className="font-display text-[14px] font-medium text-zinc-500">
                            vs
                          </span>
                        </div>

                        {/* Right Side (Mirrored) */}
                        <div className="flex min-w-0 flex-row-reverse items-center gap-3.5 md:flex-row xl:gap-4">
                          <div className="min-w-0 flex-1 md:text-right">
                            {sideBLeading && (
                              <div
                                className={`mb-1 inline-flex items-center gap-1 text-[11.5px] font-semibold leading-none tracking-tight ${
                                  barMetric === "fame"
                                    ? "text-[#52B788]"
                                    : "text-zinc-300"
                                }`}
                              >
                                {barMetric === "fame" ? (
                                  <Trophy className="h-3 w-3" />
                                ) : (
                                  <Users className="h-3 w-3 text-zinc-400" />
                                )}
                                <span>
                                  {barMetric === "fame"
                                    ? isEs
                                      ? "Victoria"
                                      : "Victory"
                                    : isEs
                                      ? "Mayoría"
                                      : "Leading"}
                                </span>
                              </div>
                            )}

                            <h2
                              title={sideB.label}
                              className="font-display truncate text-xl font-bold leading-tight tracking-[-0.02em] text-white xl:text-[24px]"
                            >
                              {renderStyledEntityLabel(sideB.label, {
                                tagClassName:
                                  "font-medium text-zinc-400 text-[0.82em] tracking-normal",
                                nameClassName: "font-bold text-white",
                                extraClassName:
                                  "font-medium text-zinc-500 text-[0.78em]",
                              })}
                            </h2>

                            <div className="tabular-nums mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-zinc-400 md:justify-end">
                              <span
                                title={formatSilver(sideB.kill_fame, language)}
                                className="font-semibold text-[#D4B475]"
                              >
                                {formatCompactFame(sideB.kill_fame)}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span>
                                {sideB.deaths} {isEs ? "muertes" : "deaths"}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span className="font-medium text-zinc-200">
                                {sideB.kills} {isEs ? "bajas" : "kills"}
                              </span>
                              <span className="text-zinc-600">·</span>
                              <span className="font-medium text-zinc-200">
                                {sideB.players} {isEs ? "jug." : "pl."}
                              </span>
                            </div>
                          </div>

                          <GuildCrest
                            name={sideB.primary_guild_name || sideB.label}
                            allianceTag={sideB.alliance_name}
                            paletteOverride={clashCrests.right.palette}
                            size={48}
                          />
                        </div>
                      </div>

                      {/* Horizontal "Clash" Power Bar (Deterministic Crest Colors Colliding) */}
                      <div className="space-y-2">
                        <div className="relative h-3.5 w-full rounded-full bg-[#09090B]/90 p-[2px] ring-1 ring-white/[0.08]">
                          <div className="flex h-full w-full overflow-hidden rounded-full">
                            <div
                              className="wl-bar-smooth h-full"
                              style={{
                                width: `${sideAPct}%`,
                                background: `linear-gradient(90deg, ${clashCrests.left.palette.barFrom} 0%, ${clashCrests.left.palette.barTo} 100%)`,
                              }}
                            />
                            <div
                              className="h-full flex-1"
                              style={{
                                background: `linear-gradient(90deg, ${clashCrests.right.palette.barTo} 0%, ${clashCrests.right.palette.barFrom} 100%)`,
                              }}
                            />
                          </div>

                          {/* Luminous center collision seam */}
                          <div
                            aria-hidden="true"
                            className="wl-clash-seam pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                            style={{ left: `${sideAPct}%` }}
                          >
                            <div
                              className="absolute top-1/2 left-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full blur-[5px]"
                              style={{
                                background: `radial-gradient(circle, rgba(255,255,255,0.85) 0%, ${clashCrests.left.palette.accent}66 45%, ${clashCrests.right.palette.accent}44 75%, transparent 100%)`,
                              }}
                            />
                            <div className="relative h-[18px] w-[2.5px] rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]" />
                          </div>
                        </div>

                        <div className="tabular-nums flex items-center justify-between gap-3 text-[12px]">
                          <div className="flex items-baseline gap-2">
                            <span
                              className="font-display text-[14px] font-bold"
                              style={{ color: clashCrests.left.palette.accent }}
                            >
                              {sideAPct}%
                            </span>
                            <span className="text-zinc-500">
                              {barMetric === "fame"
                                ? formatCompactFame(sideA.kill_fame)
                                : `${sideA.players} ${isEs ? "jug." : "pl."}`}
                            </span>
                          </div>

                          {detail.other_sides_count > 0 && (
                            <span className="truncate text-[11.5px] text-zinc-500">
                              +{detail.other_sides_count}{" "}
                              {detail.other_sides_count === 1
                                ? isEs
                                  ? "bando adicional"
                                  : "additional side"
                                : isEs
                                  ? "bandos adicionales"
                                  : "additional sides"}
                            </span>
                          )}

                          <div className="flex items-baseline gap-2">
                            <span className="text-zinc-500">
                              {barMetric === "fame"
                                ? formatCompactFame(sideB.kill_fame)
                                : `${sideB.players} ${isEs ? "jug." : "pl."}`}
                            </span>
                            <span
                              className="font-display text-[14px] font-bold"
                              style={{
                                color: clashCrests.right.palette.accent,
                              }}
                            >
                              {sideBPct}%
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3.5">
                      <GuildCrest
                        name={
                          sideA?.primary_guild_name || detail.matchup_label
                        }
                        allianceTag={sideA?.alliance_name}
                        size={46}
                      />
                      <h2 className="font-display text-xl font-bold leading-tight tracking-[-0.02em] text-white xl:text-2xl">
                        {renderStyledMatchupLabel(detail.matchup_label, {
                          tagClassName:
                            "font-medium text-zinc-400 text-[0.82em] tracking-normal",
                          nameClassName: "font-bold text-white",
                          vsClassName:
                            "mx-2.5 text-[0.72em] font-normal text-zinc-500",
                        })}
                      </h2>
                    </div>
                  )}
                </div>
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
                            const matchesShiftedRight = Boolean(
                              clashCrests?.rightColorShifted &&
                                sideB &&
                                g.guild_name.toLowerCase() ===
                                  sideB.primary_guild_name.toLowerCase(),
                            );
                            return (
                              <tr
                                key={`${g.guild_id}-${g.guild_name}`}
                                className={`transition-colors ${
                                  ownGuild
                                    ? "bg-white/[0.06]"
                                    : "hover:bg-white/[0.025]"
                                }`}
                              >
                                <td className="relative px-5 py-3">
                                  {ownGuild && (
                                    <span
                                      aria-hidden="true"
                                      className="absolute top-0 bottom-0 left-0 w-[2px] bg-zinc-100"
                                    />
                                  )}
                                  <div className="flex items-center gap-2.5">
                                    <GuildCrest
                                      name={g.guild_name}
                                      allianceTag={g.alliance_name}
                                      paletteOverride={
                                        matchesShiftedRight
                                          ? clashCrests?.right.palette
                                          : undefined
                                      }
                                      size={22}
                                    />
                                    <span className="text-[14.5px] font-semibold text-zinc-100">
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
          )}
        </div>
      </div>
    </div>
  );
}
