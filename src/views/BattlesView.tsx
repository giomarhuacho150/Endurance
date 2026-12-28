import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronRight,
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
import { BattleRoles, KillInspector } from "../components/BattleInsights";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { GuildCrest, resolveClashCrestPair } from "../components/GuildCrest";
import { InlineEmptyState, Panel, SubTabBar } from "../components/ui";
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

const battleLists = new Map<string, BattleSummaryItem[]>();
const battleDetailSessionCache = new Map<string, BattleDetail>();
const battleKillsSessionCache = new Map<string, BattleNotableKill[]>();

function cachePut<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  limit = MAX_SESSION_CACHE_ENTRIES,
): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= limit) {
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
  const extraCls = options?.extraClassName ?? "font-medium text-zinc-400";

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
  const vsCls = options?.vsClassName ?? "mx-2 font-normal text-zinc-400";
  return (
    <>
      {parts.map((part, idx) => (
        <span key={`${part}-${idx}`}>
          {idx > 0 && (
            <>
              {" "}
              <span className={vsCls}>vs</span>{" "}
            </>
          )}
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
  const listKey = JSON.stringify([server, scope, playerGuildId, query.trim()]);
  const [battles, setBattles] = useState<BattleSummaryItem[]>(
    () => battleLists.get(listKey) ?? [],
  );
  const [listLoading, setListLoading] = useState(!battles.length);
  const [listWarning, setListWarning] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const firstId = initialBattleId ?? battles[0]?.id ?? null;
  const [selectedBattleId, setSelectedBattleId] = useState<number | null>(
    firstId,
  );
  const [detail, setDetail] = useState<BattleDetail | null>(
    () => battleDetailSessionCache.get(`${server}:${firstId}`) ?? null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailStatusBanner, setDetailStatusBanner] = useState<{
    message: string;
    retrying: boolean;
    canRetry: boolean;
  } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [inspecting, setInspecting] = useState<number | null>(null);
  const [notableKills, setNotableKills] = useState<BattleNotableKill[]>(
    () => battleKillsSessionCache.get(`${server}:${firstId}`) ?? [],
  );
  const [killsLoading, setKillsLoading] = useState(false);
  const [showAllKills, setShowAllKills] = useState(false);
  const [povCooldown, setPovCooldown] = useState(false);

  const [sortKey, setSortKey] = useState<GuildSortKey>("kill_fame");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [section, setSection] = useState<"guilds" | "kills" | "mvps">("guilds");

  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const killsSeqRef = useRef(0);
  const povLockRef = useRef(false);
  const povTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detailRef = useRef<BattleDetail | null>(null);
  detailRef.current = detail;
  useEffect(() => {
    return () => {
      if (povTimerRef.current) clearTimeout(povTimerRef.current);
      povLockRef.current = false;
      setPovCooldown(false);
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
    const cached = battleLists.get(listKey);
    if (cached) {
      setBattles(cached);
      setSelectedBattleId((prev) =>
        cached.some((b) => b.id === prev)
          ? prev
          : (initialBattleId ?? cached[0]?.id ?? null),
      );
    }
    setListLoading(!cached);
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
      if (cached?.length && !resp.battles.length && resp.warning) return;
      cachePut(battleLists, listKey, resp.battles, 12);
      startTransition(() => {
        setBattles(resp.battles);
        setListWarning(resp.warning);
        setSelectedBattleId((prev) => {
          if (prev && resp.battles.some((b) => b.id === prev)) return prev;
          if (prev && initialBattleId === prev) return prev;
          return resp.battles[0]?.id ?? null;
        });
      });
    } catch (err) {
      if (seq !== listSeqRef.current) return;
      const errText = String(err);
      if (cached) {
        setListWarning(
          isEs
            ? "Sin conexión con Albion. Se muestran las últimas batallas."
            : "Albion unavailable. Showing saved battles.",
        );
      } else {
        setBattles([]);
        setSelectedBattleId(null);
        setListError(errText);
      }
    } finally {
      if (seq === listSeqRef.current) {
        startTransition(() => setListLoading(false));
      }
    }
  }, [server, scope, playerGuildId, query, initialBattleId, isEs, listKey]);

  useEffect(() => {
    const timer = setTimeout(
      () => {
        void loadBattles();
      },
      query.trim() ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      listSeqRef.current++;
    };
  }, [loadBattles, query]);

  // A guild or scope change can leave the selection empty until the list arrives.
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
  // A warm selection stays visible while both resources revalidate.
  useEffect(() => {
    if (!effectiveBattleId) {
      return;
    }

    const cacheKey = `${server}:${effectiveBattleId}`;
    setInspecting(null);
    const cachedDetail = battleDetailSessionCache.get(cacheKey);
    const cachedKills = battleKillsSessionCache.get(cacheKey);

    setShowAllKills(false);
    setDetailError(null);
    setDetailStatusBanner(null);

    if (cachedDetail) {
      setDetail(cachedDetail);
      setNotableKills(cachedKills ?? []);
    }
    setDetailLoading(!cachedDetail);
    setKillsLoading(!cachedKills);
    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let killsRetryTimer: ReturnType<typeof setTimeout> | null = null;

    const seq = ++detailSeqRef.current;
    const kSeq = ++killsSeqRef.current;

    const loadNotableKills = async (allowRetry: boolean) => {
      if (cancelled || kSeq !== killsSeqRef.current) return;
      try {
        const res = await api.fetchBattleNotableKills(
          server,
          effectiveBattleId,
        );
        if (cancelled || kSeq !== killsSeqRef.current) return;
        cachePut(battleKillsSessionCache, cacheKey, res.kills);
        startTransition(() => setNotableKills(res.kills));
        setKillsLoading(false);
      } catch (err) {
        if (cancelled || kSeq !== killsSeqRef.current) return;
        if (allowRetry && isRateLimitErrorMessage(err)) {
          killsRetryTimer = setTimeout(() => {
            void loadNotableKills(false);
          }, RATE_LIMIT_RETRY_MS);
          return;
        }
        if (!cachedKills) setNotableKills([]);
        setKillsLoading(false);
      }
    };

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

        if (!cachedKills) setNotableKills([]);
        void loadNotableKills(true);
      } catch (err) {
        if (cancelled || seq !== detailSeqRef.current) return;
        if (cachedDetail) {
          setDetailLoading(false);
          void loadNotableKills(true);
          return;
        }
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
    if (
      playerGuildId &&
      g.guild_id.toLowerCase() === playerGuildId.toLowerCase()
    ) {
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
    ((listLoading && !listError) ||
      (effectiveBattleId !== null && !detailError));

  return (
    <div className="tabular-nums">
      {inspecting !== null && (
        <KillInspector
          key={inspecting}
          eventId={inspecting}
          server={server}
          language={language}
          onClose={() => setInspecting(null)}
        />
      )}
      {/* Edge-to-Edge Master-Detail Tactical Layout */}
      <div className="flex flex-col items-start gap-4 2xl:gap-6 lg:flex-row">
        {/* LEFT COLUMN (360–410px): Scope Tabs + Search + Refresh + Scrollable Battle List */}
        <aside className="flex w-full shrink-0 flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#111114] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_10px_28px_rgba(0,0,0,0.4)] lg:sticky lg:top-0 lg:h-[calc(100vh-106px)] lg:w-[310px] xl:w-[336px] 2xl:w-[410px]">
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
                    className={`rounded px-2 py-1.5 text-[12px] font-semibold ${
                      active
                        ? "bg-white/10 text-zinc-100"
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
                <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-zinc-400" />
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
                    className="absolute top-2 right-2 text-zinc-400 hover:text-zinc-200"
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
                  className={`h-3.5 w-3.5 text-zinc-400 ${listLoading ? "wl-animate-fade" : ""}`}
                />
              </button>
            </div>

            {listWarning && (
              <div className="text-[11.5px] text-zinc-400">{listWarning}</div>
            )}
          </div>

          {/* Scrollable List */}
          <div className="flex-1 divide-y divide-white/[0.06] overflow-y-auto [scrollbar-width:thin] [scrollbar-color:#3F3F46_transparent]">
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
                    className="h-[68px] wl-animate-fade rounded-lg border border-white/[0.05] bg-[#16161A]"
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
              battles.map((battle) => (
                <BattleRow
                  key={battle.id}
                  battle={battle}
                  selected={battle.id === effectiveBattleId}
                  scope={scope}
                  language={language}
                  setSelectedBattleId={setSelectedBattleId}
                />
              ))
            )}
          </div>
        </aside>

        {/* RIGHT WORKSPACE (flex-1): Unified Clash Hero + Wide 2-Column Tactical Grid */}
        <div className="min-w-0 flex-1 space-y-4 lg:h-[calc(100vh-106px)] lg:overflow-y-auto lg:pr-2 [scrollbar-width:thin] [scrollbar-color:#3F3F46_transparent]">
          {/* Quiet non-destructive inline status banner when rate-limited or retrying */}
          {detailStatusBanner && (
            <div
              role="status"
              className="wl-animate-fade flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#16161A]/92 px-4 py-2.5 text-[12.5px] text-zinc-200"
            >
              <div className="flex items-center gap-2.5">
                {detailStatusBanner.retrying ? (
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 wl-animate-fade text-zinc-400" />
                ) : (
                  <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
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
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111114] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <div className="flex items-center justify-between border-b border-white/[0.07] bg-[#0D0D10]/60 px-5 py-3">
                  <div className="h-4 w-44 wl-animate-fade rounded bg-white/[0.06]" />
                  <div className="h-4 w-56 wl-animate-fade rounded bg-white/[0.06]" />
                  <div className="h-6 w-28 wl-animate-fade rounded bg-white/[0.06]" />
                </div>
                <div className="space-y-5 p-6">
                  <div className="flex items-center justify-between gap-6">
                    <div className="flex items-center gap-3.5">
                      <div className="h-12 w-11 wl-animate-fade rounded-lg bg-white/[0.06]" />
                      <div className="space-y-2">
                        <div className="h-6 w-48 wl-animate-fade rounded bg-white/[0.07]" />
                        <div className="h-3.5 w-36 wl-animate-fade rounded bg-white/[0.05]" />
                      </div>
                    </div>
                    <div className="flex items-center gap-3.5">
                      <div className="space-y-2 text-right">
                        <div className="ml-auto h-6 w-48 wl-animate-fade rounded bg-white/[0.07]" />
                        <div className="ml-auto h-3.5 w-36 wl-animate-fade rounded bg-white/[0.05]" />
                      </div>
                      <div className="h-12 w-11 wl-animate-fade rounded-lg bg-white/[0.06]" />
                    </div>
                  </div>
                  <div className="h-3.5 w-full wl-animate-fade rounded-full bg-white/[0.06]" />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                <div className="h-80 wl-animate-fade rounded-lg border border-white/[0.07] bg-[#111114]" />
                <div className="h-80 wl-animate-fade rounded-lg border border-white/[0.07] bg-[#111114]" />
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
              <Shield className="h-7 w-7 text-zinc-400" />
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
              className={`space-y-3 2xl:space-y-5 motion-safe:transition-opacity duration-150 ease-[var(--wl-ease)] ${
                detailLoading && detail.id !== effectiveBattleId
                  ? "opacity-75"
                  : "opacity-100"
              }`}
            >
              {/* UNIFIED "LESS IS MORE" CLASH HEADER (Zero Duplication) */}
              <section className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111114]">
                {/* Top Metadata & Controls Bar */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/[0.07] bg-[#0D0D10]/65 px-5 py-3 xl:px-6">
                  {/* Left: ID, Timestamp & Duration */}
                  <div className="tabular-nums flex flex-wrap items-center gap-2 text-[12px] text-zinc-400">
                    <span className="code-mono font-medium text-zinc-300">
                      #{detail.id}
                    </span>
                    {detailLoading && detail.id !== effectiveBattleId && (
                      <RefreshCw className="h-3 w-3 wl-animate-fade text-zinc-400" />
                    )}
                    <span className="text-zinc-400">·</span>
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
                        <span className="text-zinc-400">·</span>
                        <span className="inline-flex items-center gap-1 text-zinc-400">
                          <Clock className="h-3 w-3 text-zinc-400" />
                          {formatBattleDuration(detail.duration_secs, language)}
                        </span>
                      </>
                    )}
                  </div>

                  {/* Center: Battle Totals */}
                  <div className="tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
                    <span className="text-zinc-400">
                      <strong className="font-display font-semibold text-zinc-100">
                        {detail.total_players}
                      </strong>{" "}
                      {isEs ? "jugadores" : "players"}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span className="text-zinc-400">
                      <strong className="font-display font-semibold text-zinc-100">
                        {detail.total_kills}
                      </strong>{" "}
                      {isEs ? "bajas" : "kills"}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span
                      title={formatSilver(detail.total_fame, language)}
                      className="text-zinc-400"
                    >
                      <strong className="font-display font-bold text-zinc-100">
                        {formatCompactFame(detail.total_fame)}
                      </strong>{" "}
                      {isEs ? "fama total" : "total fame"}
                    </span>
                  </div>

                  {/* Right: YouTube POV */}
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
                              ? "Ver POV"
                              : "Find POV"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="px-5 py-3 2xl:px-7 2xl:py-5">
                  {sideA && sideB && clashCrests ? (
                    <>
                      <div className="mb-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 2xl:mb-5">
                        {[sideA, sideB].map((side, i) => {
                          const leader =
                            side.kill_fame >
                            (i === 0 ? sideB : sideA).kill_fame;
                          const total = sideA.kill_fame + sideB.kill_fame;
                          const share = total
                            ? Math.round((100 * sideA.kill_fame) / total)
                            : 0;
                          return (
                            <div
                              key={i}
                              className={`flex min-w-0 items-center gap-3 ${i ? "col-start-3 row-start-1 flex-row-reverse text-right" : ""}`}
                            >
                              <GuildCrest
                                name={side.primary_guild_name || side.label}
                                allianceTag={side.alliance_name}
                                paletteOverride={
                                  (i ? clashCrests.right : clashCrests.left)
                                    .palette
                                }
                                size={46}
                              />
                              <div className="min-w-0">
                                <h2
                                  title={side.label}
                                  className="truncate text-[19px] font-semibold tracking-tight 2xl:text-[24px]"
                                >
                                  {renderStyledEntityLabel(side.label, {
                                    tagClassName:
                                      "font-medium text-zinc-400 text-[.8em]",
                                    nameClassName: "text-white",
                                  })}
                                </h2>
                                <div
                                  className={`flex items-center gap-2 text-xs text-zinc-400 ${i ? "flex-row-reverse" : ""}`}
                                >
                                  {leader && (
                                    <span className="flex items-center gap-1 font-semibold text-[#D4B475]">
                                      <Trophy size={13} />
                                      {isEs ? "Más fama" : "Most fame"}
                                    </span>
                                  )}
                                  {side.players}{" "}
                                  {isEs ? "jugadores" : "players"}
                                </div>
                              </div>
                              {total > 0 && (
                                <strong
                                  className={`font-display text-[26px] 2xl:text-[32px] ${leader ? "text-[#D4B475]" : "text-zinc-300"} ${i ? "mr-auto" : "ml-auto"}`}
                                >
                                  {i ? 100 - share : share}%
                                </strong>
                              )}
                            </div>
                          );
                        })}
                        <span className="font-display col-start-2 row-start-1 text-sm text-zinc-400">
                          vs
                        </span>
                      </div>
                      <div className="space-y-1.5 2xl:space-y-2.5">
                        {(
                          [
                            [
                              isEs ? "Fama" : "Fame",
                              sideA.kill_fame,
                              sideB.kill_fame,
                            ],
                            [
                              isEs ? "Bajas" : "Kills",
                              sideA.kills,
                              sideB.kills,
                            ],
                            [
                              isEs ? "Muertes" : "Deaths",
                              sideA.deaths,
                              sideB.deaths,
                            ],
                            [
                              "K/D",
                              sideA.kills / Math.max(1, sideA.deaths),
                              sideB.kills / Math.max(1, sideB.deaths),
                            ],
                          ] as const
                        ).map(([label, a, b], idx) => {
                          const share = a + b ? a / (a + b) : 0;
                          const fmt = (v: number) =>
                            idx === 0
                              ? formatCompactFame(v)
                              : idx === 3
                                ? v.toFixed(2)
                                : v;
                          const bar = (value: number, right: boolean) => (
                            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.065]">
                              <div
                                className={`wl-slide h-full rounded-full ${right ? "origin-left" : "origin-right"} ${idx === 0 && value > 0.5 ? "bg-[#D4B475]" : right ? "bg-[#94A8BB]" : "bg-zinc-300"}`}
                                style={{ transform: `scaleX(${value})` }}
                              />
                            </div>
                          );
                          return (
                            <div
                              key={label}
                              className="grid grid-cols-[65px_1fr_68px_1fr_65px] items-center gap-2 text-[13px] font-semibold 2xl:text-sm"
                            >
                              <span
                                title={
                                  idx === 0
                                    ? formatSilver(a, language)
                                    : undefined
                                }
                              >
                                {fmt(a)}
                              </span>
                              {bar(share, false)}
                              <span className="text-center text-xs font-medium text-zinc-300">
                                {label}
                              </span>
                              {bar(a + b ? 1 - share : 0, true)}
                              <span
                                className="text-right"
                                title={
                                  idx === 0
                                    ? formatSilver(b, language)
                                    : undefined
                                }
                              >
                                {fmt(b)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center gap-3.5">
                      <GuildCrest
                        name={sideA?.primary_guild_name || detail.matchup_label}
                        allianceTag={sideA?.alliance_name}
                        size={46}
                      />
                      <h2 className="font-display text-xl font-bold leading-tight tracking-[-0.02em] text-white xl:text-2xl">
                        {renderStyledMatchupLabel(detail.matchup_label, {
                          tagClassName:
                            "font-medium text-zinc-400 text-[0.82em] tracking-normal",
                          nameClassName: "font-bold text-white",
                          vsClassName:
                            "mx-2.5 text-[0.72em] font-normal text-zinc-400",
                        })}
                      </h2>
                    </div>
                  )}
                </div>
              </section>

              <BattleRoles
                detail={detail}
                kills={notableKills}
                language={language}
              />

              <SubTabBar<"guilds" | "kills" | "mvps">
                activeTab={section}
                onChange={setSection}
                tabs={[
                  {
                    id: "guilds",
                    label: isEs ? "Gremios y alianzas" : "Guilds & alliances",
                  },
                  {
                    id: "kills",
                    label: isEs ? "Bajas destacadas" : "Notable kills",
                  },
                  { id: "mvps", label: "MVPs" },
                ]}
                right={
                  <span className="text-xs text-zinc-400">
                    {section === "guilds"
                      ? sortedGuilds.length + (isEs ? " gremios" : " guilds")
                      : section === "kills"
                        ? notableKills.length + (isEs ? " bajas" : " kills")
                        : ""}
                  </span>
                }
              />
              {section === "guilds" ? (
                <Panel className="min-w-0 overflow-hidden">
                  {sortedGuilds.length === 0 ? (
                    <InlineEmptyState
                      message={
                        isEs
                          ? "Sin desglose de gremios disponible."
                          : "No guild breakdown available."
                      }
                    />
                  ) : (
                    <div className="overflow-x-auto overflow-y-auto">
                      <table className="w-full text-left text-[12px] 2xl:text-[13px] max-2xl:[&_th]:px-1.5 max-2xl:[&_td]:px-1.5 max-2xl:[&_tr>:first-child]:pl-3 max-2xl:[&_tr>:last-child]:pr-3">
                        <thead className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#0D0D10] text-xs font-semibold text-zinc-400">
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
                                    className={`inline-flex items-center gap-1 ${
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
                          {sortedGuilds.map((g) => (
                            <GuildRow
                              key={`${g.guild_id}-${g.guild_name}`}
                              g={g}
                              ownGuild={isPlayerGuild(g)}
                              language={language}
                            />
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>
              ) : section === "kills" ? (
                <Panel className="overflow-hidden">
                  {killsLoading && notableKills.length === 0 ? (
                    <div className="space-y-2 p-4">
                      {Array.from({ length: 4 }, (_, i) => (
                        <div
                          key={`ksk-${i}`}
                          className="h-12 wl-animate-fade rounded-md bg-[#16161A]"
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
                      <div className="divide-y divide-white/[0.06] overflow-y-auto">
                        {(showAllKills
                          ? notableKills
                          : notableKills.slice(0, 8)
                        ).map((ev) => (
                          <KillRow
                            ev={ev}
                            key={ev.event_id}
                            language={language}
                            setInspecting={setInspecting}
                          />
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
              ) : !detail.top_killers.length && !detail.top_fame.length ? (
                <InlineEmptyState
                  message={
                    isEs ? "Sin jugadores destacados." : "No featured players."
                  }
                />
              ) : (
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
                                idx === 0 ? "text-zinc-100" : "text-zinc-400"
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-semibold text-zinc-100">
                                {p.name}
                              </div>
                              {(p.guild_name || p.alliance_name) && (
                                <div className="truncate text-[11px] text-zinc-400">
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
                            <div className="text-[11px] text-zinc-400">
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
                        {isEs ? "MVPs · Mayor fama" : "MVPs · Top kill fame"}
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
                                idx === 0 ? "text-zinc-100" : "text-zinc-400"
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-semibold text-zinc-100">
                                {p.name}
                              </div>
                              {(p.guild_name || p.alliance_name) && (
                                <div className="truncate text-[11px] text-zinc-400">
                                  {p.alliance_name
                                    ? `[${p.alliance_name}] `
                                    : ""}
                                  {p.guild_name ?? ""}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="tabular-nums shrink-0 text-right">
                            <div className="font-display text-[13.5px] font-semibold text-zinc-100">
                              {formatCompactFame(p.kill_fame)}
                            </div>
                            <div className="text-[11px] text-zinc-400">
                              {p.kills}K / {p.deaths}D
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </Panel>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const BattleRow = memo(function BattleRow({
  battle,
  selected,
  language,
  scope,
  setSelectedBattleId,
}: {
  battle: BattleSummaryItem;
  selected: boolean;
  language: Language;
  scope: BattleScope;
  setSelectedBattleId: (id: number) => void;
}) {
  const isEs = language === "es";
  const timeInfo = formatHumanTimestamp(battle.start_time, language);
  return (
    <button
      type="button"
      onClick={() => setSelectedBattleId(battle.id)}
      className={`wl-defer [contain-intrinsic-block-size:auto_76px] relative flex w-full flex-col gap-1.5 px-4 py-3 text-left ${
        selected ? "bg-[#16161A]/95" : "hover:bg-white/[0.03]"
      }`}
    >
      {selected && (
        <span
          aria-hidden="true"
          className="absolute top-0 bottom-0 left-0 w-[2px] bg-zinc-100"
        />
      )}

      <div className="flex w-full items-start justify-between gap-2">
        <span
          title={battle.matchup_label}
          className={`min-w-0 line-clamp-2 wrap-break-word text-[14px] font-semibold tracking-tight ${
            selected ? "text-white" : "text-zinc-100"
          }`}
        >
          {renderStyledMatchupLabel(battle.matchup_label, {
            tagClassName: "font-medium text-zinc-400",
            nameClassName: selected
              ? "font-semibold text-white"
              : "font-semibold text-zinc-100",
            vsClassName: "mx-0.5 font-normal text-zinc-400",
          })}
        </span>
        <span
          title={timeInfo.exactUtc}
          className="tabular-nums shrink-0 text-[11px] text-zinc-400"
        >
          {timeInfo.label}
        </span>
      </div>

      <div className="tabular-nums flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-zinc-400">
        <span className="inline-flex items-center gap-1 text-zinc-200">
          <Users className="h-3 w-3 text-zinc-400" />
          {battle.total_players}
        </span>
        <span className="text-zinc-400">·</span>
        <span className="inline-flex items-center gap-1">
          <Swords className="h-3 w-3 text-zinc-400" />
          {battle.total_kills} {isEs ? "bajas" : "kills"}
        </span>
        <span className="text-zinc-400">·</span>
        <span className="font-semibold text-zinc-200">
          {formatCompactFame(battle.total_fame)} {isEs ? "fama" : "fame"}
        </span>
        {battle.other_sides_count > 0 && (
          <span className="text-zinc-400">+{battle.other_sides_count}</span>
        )}
        {battle.contains_player_guild && scope !== "guild" && (
          <span className="font-medium text-zinc-200">
            · {isEs ? "Tu gremio" : "Your guild"}
          </span>
        )}
      </div>
    </button>
  );
});

const KillRow = memo(function KillRow({
  ev,
  language,
  setInspecting,
}: {
  ev: BattleNotableKill;
  language: Language;
  setInspecting: (id: number) => void;
}) {
  const isEs = language === "es";
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={
        (isEs ? "Ver equipo de " : "Inspect gear for ") +
        ev.killer_name +
        " vs " +
        ev.victim_name
      }
      onClick={() => setInspecting(ev.event_id)}
      className="wl-defer [contain-intrinsic-block-size:auto_60px] wl-slide group flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-[#16161A] focus-visible:bg-[#16161A] focus-visible:outline-offset-[-2px] motion-safe:hover:[transform:translateY(-1px)] 2xl:gap-3 2xl:px-4"
    >
      {/* Killer and victim */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <AlbionItemIcon
          itemId={ev.killer_weapon ?? ""}
          quality={ev.killer_weapon_quality}
          size={34}
          alt={ev.killer_name}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[14px]">
            <span className="truncate font-semibold text-zinc-100">
              {ev.killer_name}
            </span>
            {ev.killer_ip > 0 && (
              <span className="tabular-nums shrink-0 text-[10.5px] text-zinc-400">
                {ev.killer_ip}
              </span>
            )}
          </div>
          {ev.killer_guild && (
            <div className="truncate text-[12px] text-zinc-400">
              {ev.killer_alliance ? `[${ev.killer_alliance}] ` : ""}
              {ev.killer_guild}
            </div>
          )}
        </div>

        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />

        <AlbionItemIcon
          itemId={ev.victim_weapon ?? ""}
          quality={ev.victim_weapon_quality}
          size={34}
          alt={ev.victim_name}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[14px]">
            <span className="truncate font-medium text-zinc-300">
              {ev.victim_name}
            </span>
            {ev.victim_ip > 0 && (
              <span className="tabular-nums shrink-0 text-[10.5px] text-zinc-400">
                {ev.victim_ip}
              </span>
            )}
          </div>
          {ev.victim_guild && (
            <div className="truncate text-[12px] text-zinc-400">
              {ev.victim_alliance ? `[${ev.victim_alliance}] ` : ""}
              {ev.victim_guild}
            </div>
          )}
        </div>
      </div>

      {/* Kill Fame + Participants */}
      <div className="tabular-nums shrink-0 text-right">
        <div
          title={formatSilver(ev.kill_fame, language)}
          className="font-display text-[13px] font-semibold text-zinc-100"
        >
          {formatCompactFame(ev.kill_fame)}
        </div>
        <div className="text-[12px] text-zinc-400">
          {ev.participants > Math.max(1, ev.reported_participants) ? (isEs ? "Grupo de " : "Group of ") + ev.participants : ev.participants + (isEs ? " jug." : " pl.")}
        </div>
      </div>
      <ChevronRight
        className="wl-slide shrink-0 text-zinc-400 group-hover:text-white motion-safe:group-hover:[transform:translateX(2px)]"
        size={15}
      />
    </button>
  );
});

const GuildRow = memo(function GuildRow({
  g,
  ownGuild,
  language,
}: {
  g: BattleGuildStat;
  ownGuild: boolean;
  language: Language;
}) {
  const isEs = language === "es";
  return (
    <tr
      className={` ${ownGuild ? "bg-white/[0.06]" : "hover:bg-white/[0.025]"}`}
    >
      <td className="relative px-5 py-3">
        {ownGuild && (
          <span
            aria-hidden="true"
            className="absolute top-0 bottom-0 left-0 w-[2px] bg-zinc-100"
          />
        )}
        <div className="flex min-w-0 items-center gap-2 2xl:gap-2.5">
          <div className="min-w-0">
            <span className="text-[13px] wrap-anywhere 2xl:text-[14.5px] font-semibold text-zinc-100">
              {g.guild_name}
            </span>
            {g.alliance_name && (
              <span className="ml-2 inline text-xs font-medium text-zinc-400 2xl:text-[12.5px]">
                [{g.alliance_name}]
              </span>
            )}
          </div>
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
        className="tabular-nums whitespace-nowrap py-3.5 pr-5 pl-3.5 text-right font-semibold text-zinc-100"
      >
        {formatCompactFame(g.kill_fame)}
      </td>
    </tr>
  );
});
