import { fraction } from "../lib/combatMath";
import {
  memo,
  useLayoutEffect,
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
import { KillInspector } from "../components/BattleInsights";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { SlidingIndicator } from "../components/TopNav";
import { InlineEmptyState } from "../components/ui";
import {
  formatCompactFame,
  formatHumanTimestamp,
  formatExactUtcTooltip,
  formatSilver,
  parseUtcDate,
  TEXT,
} from "../lib/i18n";
import { api } from "../lib/tauri";
import {
  battleTime, matchesBattle, mergeBattlePage, orderBattles, type BattleFeed, type ZvzOrder,
} from "../lib/battleOrder";
import type {
  AlbionServer,
  BattleDetail,
  BattleGuildStat,
  BattleNotableKill,
  BattleListResponse,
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
  onNotify?: (msg: string) => void;
}

type GuildSortKey = "players" | "kills" | "deaths" | "kd_ratio" | "kill_fame";

const FAME_SPARKLES = [
  { left: "14%", top: "24%", size: 7, delay: "0s", dur: "2.5s", kind: "star" },
  { left: "36%", top: "54%", size: 5.5, delay: "0.8s", dur: "3.0s", kind: "star" },
  { left: "58%", top: "22%", size: 6.5, delay: "1.4s", dur: "2.7s", kind: "star" },
  { left: "78%", top: "52%", size: 5.5, delay: "0.45s", dur: "3.2s", kind: "star" },
  { left: "26%", top: "48%", size: 2.2, delay: "1.1s", dur: "2.6s", kind: "dot" },
  { left: "48%", top: "34%", size: 2, delay: "0.3s", dur: "2.9s", kind: "dot" },
  { left: "70%", top: "28%", size: 2.2, delay: "1.7s", dur: "3.1s", kind: "dot" },
] as const;

const BATTLE_SWITCH_DEBOUNCE_MS = 140;
const RATE_LIMIT_RETRY_MS = 1500;
const MAX_SESSION_CACHE_ENTRIES = 120;

// Separate maps keep each resource typed. A request can finish after Activity
// disconnects its effects. Cache the result, but never commit to a stale view.
function shareRequest<T>() {
  const pending = new Map<string, Promise<T>>();
  return (key: string, load: () => Promise<T>) => {
    const current = pending.get(key);
    if (current) return current;
    const request = load().finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

const requestList = shareRequest<Awaited<ReturnType<typeof api.fetchBattles>>>();
const requestDetail = shareRequest<BattleDetail>();
const requestKills = shareRequest<BattleNotableKill[]>();
interface CachedFeed extends BattleFeed {
  fetchedAt: number;
  warning: BattleListResponse["warning"];
  delayedSince: string | null;
}
const battleLists = new Map<string, CachedFeed>();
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
  onNotify,
}: BattlesViewProps) {
  const isEs = language === "es";
  const playerGuildId = playerSnapshot?.guild_id ?? null;
  const playerGuildName = playerSnapshot?.guild_name ?? null;

  const [scope, setScope] = useState<BattleScope>(() => {
    if (initialScope) return initialScope;
    return playerGuildId ? "guild" : "zvz";
  });
  const [query, setQuery] = useState("");
  const t = TEXT[language];
  const listKey = JSON.stringify([server, scope, playerGuildId]);
  const [zvzOrder, setZvzOrder] = useState<ZvzOrder>("recent");
  const [feed, setFeed] = useState(() => battleLists.get(listKey));
  const battles = useMemo(() => orderBattles(
    (feed?.rows ?? []).filter(row => matchesBattle(row, query)), scope, zvzOrder,
  ), [feed, query, scope, zvzOrder]);
  const selections = useRef(new Map<string, number>());
  const [loading, setLoading] = useState<"head" | "next" | null>(
    () => battleLists.has(listKey) ? null : "head",
  );
  const listLoading = loading !== null;
  const [listError, setListError] = useState<"page" | "offline" | "failed" | null>(null);
  const delayed = formatExactUtcTooltip(feed?.delayedSince);
  const listWarning = [
    listError === "page" ? t.battlePageFailed : listError === "offline" ? t.battleUnavailable
      : feed?.warning === "saved" ? t.battleSaved : feed?.warning === "empty" ? t.battleEmpty
      : feed?.warning === "partial" ? t.battlePartial : null,
    delayed && t.battleDelayed + " · " + delayed,
  ].filter(Boolean).join(" ");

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


  const listSeqRef = useRef(0);
  const listFlight = useRef<number | null>(null);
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

  const selectBattle = useCallback((id: number) => {
    cachePut(selections.current, listKey, id, 12);
    setSelectedBattleId(id);
  }, [listKey]);

  // Scope changes invalidate pending work before paint. Search and the two
  // presentation orders are local, so neither can lose an in-flight page.
  useLayoutEffect(() => {
    const cached = battleLists.get(listKey);
    setFeed(cached);
    setLoading(cached ? null : "head");
    setListError(null);
    const remembered = selections.current.get(listKey);
    setSelectedBattleId(remembered ?? initialBattleId);
    return () => { listSeqRef.current++; };
  }, [listKey, initialBattleId]);

  const loadBattles = useCallback(async (mode: "initial" | "refresh" | "next" = "initial") => {
    if (listFlight.current === listSeqRef.current) return;
    const cached = battleLists.get(listKey);
    if (mode === "initial" && cached && Date.now() - cached.fetchedAt < 60_000) return;
    const more = mode === "next";
    const page = more ? cached?.next : null;
    if (more && !page) return;
    const seq = ++listSeqRef.current;
    listFlight.current = seq;
    setLoading(more ? "next" : "head");
    setListError(null);
    try {
      const resp = await requestList(JSON.stringify([listKey, mode, page]), () =>
        api.fetchBattles(server, scope, playerGuildId, null, mode === "refresh", page),
      );
      if (seq !== listSeqRef.current) return;
      if (resp.server !== server || resp.scope !== scope || !Array.isArray(resp.battles)) {
        throw new Error("invalid battle page");
      }
      const keepSaved = !more && cached?.rows.length && !resp.battles.length && resp.warning;
      const result: CachedFeed = keepSaved ? { ...cached, warning: "saved" } : {
        ...mergeBattlePage(more ? cached : undefined, resp.battles, scope, resp.next_page ?? null),
        fetchedAt: Date.now(),
        warning: resp.warning,
        delayedSince: more ? cached?.delayedSince ?? null : resp.delayed_since,
      };
      cachePut(battleLists, listKey, result, 12);
      setFeed(result);
      setSelectedBattleId(id => id === initialBattleId || result.rows.some(b => b.id === id) ? id : null);
    } catch {
      if (seq === listSeqRef.current) setListError(more ? "page" : cached ? "offline" : "failed");
    } finally {
      if (listFlight.current === seq) listFlight.current = null;
      if (seq === listSeqRef.current) setLoading(null);
    }
  }, [server, scope, playerGuildId, initialBattleId, listKey]);

  useEffect(() => { void loadBattles(); }, [loadBattles]);

  const effectiveBattleId = selectedBattleId && (
    battles.some(b => b.id === selectedBattleId) || (initialBattleId === selectedBattleId && !query.trim())
  ) ? selectedBattleId : battles[0]?.id ?? null;

  // Clear stale detail only once a list load finishes with zero battles
  useLayoutEffect(() => {
    if (!effectiveBattleId && !listLoading) {
      setDetail(null);
      setDetailLoading(false);
      setInspecting(null);
      setDetailError(null);
      setDetailStatusBanner(null);
      setNotableKills([]);
      setKillsLoading(false);
      setShowAllKills(false);
    }
  }, [effectiveBattleId, listLoading]);

  // Debounced, session-cached battle detail + notable kills fetcher with non-destructive 429 retry
  // A warm selection stays visible while both resources revalidate.
  useLayoutEffect(() => {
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
        const kills = await requestKills(cacheKey, async () => {
          const res = await api.fetchBattleNotableKills(server, effectiveBattleId);
          cachePut(battleKillsSessionCache, cacheKey, res.kills);
          return res.kills;
        });
        if (cancelled || kSeq !== killsSeqRef.current) return;
        setNotableKills(kills);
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
        const res = await requestDetail(cacheKey, async () => {
          const result = await api.fetchBattleDetail(server, effectiveBattleId);
          cachePut(battleDetailSessionCache, cacheKey, result);
          return result;
        });
        if (cancelled || seq !== detailSeqRef.current) return;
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
              ? "Volveremos a intentarlo en unos segundos…"
              : "Trying again in a moment…",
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

        const unavailable = isEs
          ? "No se pudo cargar la batalla."
          : "Could not load this battle.";
        if (detailRef.current) {
          // Preserve currently visible battle non-destructively instead of blanking the panel
          setDetailStatusBanner({
            message: rateLimited
              ? isEs
                ? "Demasiadas consultas seguidas. Mostrando la batalla anterior."
                : "Too many requests in a row. Showing previous battle."
              : unavailable,
            retrying: false,
            canRetry: true,
          });
        } else {
          setDetailError(
            rateLimited
              ? isEs
                ? "Muchas consultas seguidas. Espera unos segundos y reintenta."
                : "Too many requests in a row. Wait a few seconds and retry."
              : unavailable,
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
      onNotify?.(isEs ? "Abierto en tu navegador" : "Opened in your browser");
    } catch {
      onNotify?.(isEs ? "No se pudo abrir el navegador." : "Could not open browser.");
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

  const battleStart = parseUtcDate(detail?.start_time);
  const [sideA, sideB] = useMemo(
    () => [...(detail?.guilds ?? [])]
      .filter((guild) => guild.guild_name.trim())
      .sort((a, b) => b.players - a.players || b.kill_fame - a.kill_fame),
    [detail],
  );
  const combinedFame = (sideA?.kill_fame ?? 0) + (sideB?.kill_fame ?? 0);
  const fameShare = sideA && sideB && combinedFame > 0
    ? Math.round(100 * fraction(sideA.kill_fame, combinedFame))
    : null;

  const waitingForDetail =
    !detail &&
    ((listLoading && !listError) ||
      (effectiveBattleId !== null && !detailError));

  return (
    <div className="wl-battles tabular-nums">
      {inspecting !== null && (
        <KillInspector
          key={inspecting}
          eventId={inspecting}
          server={server}
          language={language}
          playerName={playerSnapshot?.name}
          onClose={() => setInspecting(null)}
        />
      )}
      {/* Edge-to-Edge Master-Detail Tactical Layout */}
      <div className="flex flex-col items-start gap-4 2xl:gap-6 lg:flex-row">
        {/* LEFT COLUMN (360–410px): Scope Tabs + Search + Refresh + Scrollable Battle List */}
        <aside className="flex w-full shrink-0 flex-col overflow-visible rounded-2xl pandora-glass lg:sticky lg:top-0 lg:h-[calc(100vh-106px)] lg:w-[360px] xl:w-[410px]">
          {/* Scope Tabs, Search & Refresh */}
          <div className="space-y-2.5 border-b border-white/[0.08] p-3.5">
            <div className="relative grid grid-cols-3 gap-1 rounded-full bg-white/[0.05] p-1">
              <SlidingIndicator active={scope} />
              {scopeTabs.map((tab) => {
                const active = scope === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setScope(tab.id)}
                    aria-pressed={active}
                    className="pandora-press pandora-sunlight-hover relative rounded-full px-1 py-1.5 text-[12px] font-semibold text-zinc-300 hover:text-white aria-pressed:text-white"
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
                onClick={() => void loadBattles("refresh")}
                title={isEs ? "Actualizar batallas" : "Refresh battles"}
                aria-label={isEs ? "Actualizar batallas" : "Refresh battles"}
                className="wl-btn-secondary inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-md"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-zinc-400 ${listLoading ? "wl-animate-fade" : ""}`}
                />
              </button>
            </div>

            {scope === "zvz" && (
              <div role="group" aria-label={isEs ? "Orden de batallas" : "Battle order"} className="relative mx-auto flex w-fit rounded-full bg-white/5 p-0.5">
                <SlidingIndicator active={zvzOrder} />
                {(["recent", "fame"] as const).map((order) => (
                  <button type="button" key={order} data-tab={order}
                    className="relative rounded-full px-3 py-1 text-xs font-medium text-zinc-300 hover:text-white aria-pressed:text-white"
                    aria-pressed={zvzOrder === order}
                    onClick={() => setZvzOrder(order)}>
                    {order === "fame" ? (isEs ? "Por fama" : "By fame") : (isEs ? "Más recientes" : "Most recent")}
                  </button>
                ))}
              </div>
            )}
            {listWarning && (
              <div role="status" className="text-[11.5px] text-slate-300">{listWarning}</div>
            )}
          </div>

          {/* Scrollable List */}
          <div key={scope + zvzOrder} aria-busy={listLoading} className="min-h-0 flex-1 divide-y divide-white/[0.06] overflow-y-auto overscroll-contain rounded-b-2xl">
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
              <p role="status" className="p-5 text-sm text-slate-300">
                {isEs ? "Buscando batallas…" : "Finding battles…"}
              </p>
            ) : listError === "failed" ? (
              <div className="space-y-3 p-5 text-[13px] text-zinc-200">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />
                  <span>{t.battleLoadFailed}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadBattles("refresh")}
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
                  setSelectedBattleId={selectBattle}
                />
              ))
            )}
            {feed?.next && (
              <button
                type="button"
                disabled={listLoading}
                onClick={() => void loadBattles("next")}
                className="pandora-press flex w-full items-center justify-center gap-2 py-4 text-[13px] font-semibold text-slate-200 hover:bg-white/5 hover:text-white disabled:opacity-60"
              >
                <ArrowDown size={14} aria-hidden />
                {loading === "next" ? t.battleLoadingMore : t.battleLoadMore}
              </button>
            )}
          </div>
        </aside>

        {/* RIGHT WORKSPACE (flex-1): Unified Clash Hero + Wide 2-Column Tactical Grid */}
        <div className="min-w-0 flex-1 space-y-4 lg:h-[calc(100vh-106px)] lg:overflow-y-auto motion-safe:scroll-smooth lg:pr-2">
          {/* Quiet non-destructive inline status banner when rate-limited or retrying */}
          {detailStatusBanner && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg pandora-glass-elevated px-4 py-2.5 text-[12.5px] text-zinc-200"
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

          {waitingForDetail ? (
            <p role="status" className="flex items-center gap-2 p-5 text-sm text-slate-200">
              <RefreshCw className="size-4 motion-safe:animate-spin" />
              {isEs ? "Cargando batalla…" : "Loading battle…"}
            </p>
          ) : !detail && detailError ? (
            <section className="pandora-glass rounded-2xl space-y-3 p-6">
              <div className="flex items-center gap-2 text-[13.5px] text-zinc-200">
                <AlertCircle className="h-4 w-4 text-zinc-400" />
                <span>{detailError}</span>
              </div>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
              >
                {isEs ? "Reintentar" : "Retry"}
              </button>
            </section>
          ) : !detail ? (
            <section className="pandora-glass rounded-2xl flex min-h-[260px] flex-col items-center justify-center gap-2 p-8 text-center">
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
            </section>
          ) : (
            <div className="space-y-3 2xl:space-y-5" aria-busy={detailLoading}>
              <section className="pandora-glass-elevated overflow-hidden rounded-2xl tabular-nums">
                <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/[0.08] px-5 py-3 text-xs text-zinc-300">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {battleStart && (
                      <time
                        dateTime={battleStart.toISOString()}
                        title={formatHumanTimestamp(detail.start_time, language).exactUtc}
                        className="font-medium whitespace-nowrap text-zinc-200"
                      >
                        {battleStart.toLocaleDateString(isEs ? "es-ES" : "en-GB", {
                          day: "numeric", month: "short", year: "numeric",
                        })} · {battleStart.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                      </time>
                    )}
                    {detail.duration_secs > 0 && (
                      <span className="whitespace-nowrap text-zinc-400">
                        {battleStart ? "· " : ""}{formatBattleDuration(detail.duration_secs, language)}
                      </span>
                    )}
                    <span className="whitespace-nowrap text-zinc-400">
                      {battleStart || detail.duration_secs > 0 ? "· " : ""}
                      {detail.total_players} {isEs ? "jugadores" : "players"} · {detail.total_kills} {isEs ? "bajas" : "kills"} ·{" "}
                      <span title={formatSilver(detail.total_fame, language)}>
                        {formatCompactFame(detail.total_fame)} {isEs ? "fama" : "fame"}
                      </span>
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {detailLoading && detail.id !== effectiveBattleId && (
                      <RefreshCw className="wl-animate-fade size-3.5 text-zinc-400" />
                    )}
                    {detail.total_players >= 40 && (
                      <button
                        type="button"
                        disabled={povCooldown}
                        onClick={() => void handleSearchYoutubePov(detail)}
                        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
                      >
                        <Play className="h-3 w-3 text-zinc-400" />
                        <span>
                          {povCooldown
                            ? isEs
                              ? "Abriendo…"
                              : "Opening…"
                            : isEs
                              ? "Buscar en YouTube"
                              : "Search YouTube"}
                        </span>
                      </button>
                    )}
                  </div>
                </header>
                <div className="px-4 py-3">
                  {sideA && sideB ? (
                    <>
                      <div key={detail.id} className="pandora-swap relative grid grid-cols-2 items-end gap-16">
                        <span className="font-display absolute bottom-0 left-1/2 flex -translate-x-1/2 flex-col items-center leading-tight">
                          <img
                            src="/assets/icons/albion/icon_module_attack.png"
                            alt=""
                            width={28}
                            height={28}
                            draggable={false}
                            className="mb-0.5 size-7 object-contain opacity-90"
                          />
                          <span className="text-xl font-bold text-zinc-100 xl:text-2xl">VS</span>
                        </span>
                        {[sideA, sideB].map((side, i) => (
                          <h2 key={side.guild_id} className={`min-w-0 ${i ? "text-right" : ""}`} title={side.guild_name}>
                            {side.alliance_name && (
                              <span className="block truncate text-xs font-medium text-zinc-400">[{side.alliance_name}]</span>
                            )}
                            <span className={`font-display block truncate text-2xl xl:text-3xl ${side.kill_fame < (i ? sideA : sideB).kill_fame ? "font-semibold text-zinc-300" : "font-bold text-white"}`}>
                              {side.guild_name}
                            </span>
                          </h2>
                        ))}
                      </div>
                      {fameShare !== null && (
                        <div className="my-3">
                          <div className="font-display mb-2 grid grid-cols-[1fr_auto_1fr] items-center text-2xl font-bold tabular-nums xl:text-3xl">
                            <span className={fameShare >= 50 ? "text-white" : "text-zinc-300"}>
                              {fameShare}%
                            </span>
                            <span className="text-sm font-semibold text-zinc-200 xl:text-base">{isEs ? "Reparto de fama" : "Fame share"}</span>
                            <span className={`text-right ${100 - fameShare > 50 ? "text-white" : "text-zinc-300"}`}>
                              {100 - fameShare}%
                            </span>
                          </div>
                          <div className="pandora-fame-track flex h-4 rounded-full">
                            <div
                              className="pandora-fame-fill"
                              style={{ width: `${Math.max(0, Math.min(100, fameShare))}%` }}
                            >
                              <span aria-hidden="true" className="pandora-fame-sheen" />
                              <span aria-hidden="true" className="pandora-fame-sparkles">
                                {FAME_SPARKLES.map((sp, i) =>
                                  sp.kind === "star" ? (
                                    <svg
                                      key={i}
                                      viewBox="0 0 12 12"
                                      width={sp.size}
                                      height={sp.size}
                                      className="pandora-fame-spark"
                                      style={{
                                        left: sp.left,
                                        top: sp.top,
                                        animationDelay: sp.delay,
                                        animationDuration: sp.dur,
                                      }}
                                    >
                                      <path
                                        d="M6 0.4C6.45 3.6 8.4 5.55 11.6 6C8.4 6.45 6.45 8.4 6 11.6C5.55 8.4 3.6 6.45 0.4 6C3.6 5.55 5.55 3.6 6 0.4Z"
                                        fill="currentColor"
                                      />
                                    </svg>
                                  ) : (
                                    <span
                                      key={i}
                                      className="pandora-fame-dot"
                                      style={{
                                        left: sp.left,
                                        top: sp.top,
                                        width: `${sp.size}px`,
                                        height: `${sp.size}px`,
                                        animationDelay: sp.delay,
                                        animationDuration: sp.dur,
                                      }}
                                    />
                                  ),
                                )}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                      <div className="mt-2 space-y-0.5">
                        {(
                          [
                            [
                              isEs ? "Jugadores" : "Players",
                              sideA.players,
                              sideB.players,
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
                              "ratio",
                            ],
                            [
                              isEs ? "Fama" : "Fame",
                              sideA.kill_fame,
                              sideB.kill_fame,
                              "fame",
                            ],
                          ] as const
                        ).map(([label, a, b, format]) => {
                          const isFame = format === "fame";
                          const share = fraction(a, a + b);
                          const fmt = (v: number) =>
                            isFame
                              ? formatCompactFame(v)
                              : format === "ratio"
                                ? v.toFixed(2)
                                : v;
                          const bar = (value: number, right: boolean) => (
                            <div className="h-2 rounded-full bg-white/[0.07]">
                              <div
                                className={`wl-slide h-full rounded-full ${right ? "origin-left" : "origin-right"} ${
                                  value >= 0.5
                                    ? right
                                      ? "bg-slate-300/75"
                                      : "bg-zinc-100/85"
                                    : right
                                      ? "bg-slate-400/38"
                                      : "bg-zinc-300/45"
                                }`}
                                style={{ transform: `scaleX(${value})` }}
                              />
                            </div>
                          );
                          return (
                            <div
                              key={label}
                              className="grid grid-cols-[1fr_5rem_5rem_5rem_1fr] items-center gap-2 py-1 text-sm font-semibold text-zinc-100"
                            >
                              {bar(share, false)}
                              <span
                                className="text-right"
                                title={
                                  isFame
                                    ? formatSilver(a, language)
                                    : undefined
                                }
                              >
                                {fmt(a)}
                              </span>
                              <span className="text-center text-sm font-medium tracking-normal text-zinc-300">
                                {label}
                              </span>
                              <span
                                className="text-left"
                                title={
                                  isFame
                                    ? formatSilver(b, language)
                                    : undefined
                                }
                              >
                                {fmt(b)}
                              </span>
                              {bar(fraction(b, a + b), true)}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center gap-3.5">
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

              <section className="pandora-glass rounded-2xl min-w-0 overflow-hidden">
                <h3 className="font-display flex items-center gap-2 border-b border-white/[0.08] px-4 py-3 text-base font-semibold text-zinc-100">
                  <Shield size={16} />
                  {isEs ? "Gremios y alianzas" : "Guilds & alliances"}
                  <span className="text-xs text-zinc-400">{sortedGuilds.length}</span>
                </h3>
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
                    <table className="w-full text-left text-sm tabular-nums 2xl:text-base 2xl:[&_td]:py-4 max-2xl:[&_th]:px-1.5 max-2xl:[&_td]:px-1.5 max-2xl:[&_tr>:first-child]:pl-3 max-2xl:[&_tr>:last-child]:pr-3">
                      <thead className="sticky top-0 z-10 border-b border-white/[0.08] bg-[rgba(24,29,41,0.94)] text-[13px] font-semibold text-slate-300">
                        <tr>
                          <th className="px-5 py-3">
                            {isEs ? "Gremio y alianza" : "Guild and alliance"}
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
              </section>

              <section className="pandora-glass rounded-2xl overflow-hidden">
                <h3 className="font-display flex items-center gap-2 border-b border-white/[0.08] px-4 py-3 text-base font-semibold text-zinc-100">
                  <img
                    src="/assets/icons/albion/icon_module_attack.png"
                    alt=""
                    width={20}
                    height={20}
                    draggable={false}
                    className="size-5 shrink-0 object-contain"
                  />
                  {isEs ? "Bajas destacadas" : "Notable kills"}
                  <span className="text-xs text-zinc-400">{notableKills.length}</span>
                </h3>
                {killsLoading && notableKills.length === 0 ? (
                  <p role="status" className="p-4 text-sm text-slate-300">
                    {isEs ? "Cargando bajas…" : "Loading kills…"}
                  </p>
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
                          playerName={playerSnapshot?.name}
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
              </section>

              <section className="pandora-glass rounded-2xl overflow-hidden">
                <h3 className="font-display flex items-center gap-2 border-b border-white/[0.08] px-4 py-3 text-base font-semibold text-zinc-100">
                  <Trophy size={16} />
                  {isEs ? "Destacados" : "Top players"}
                </h3>
                {!detail.top_killers.length && !detail.top_fame.length ? (
                  <InlineEmptyState
                    message={
                      isEs ? "Sin jugadores destacados." : "No featured players."
                    }
                  />
                ) : (
                  <div className="grid grid-cols-1 divide-y divide-white/[0.08] overflow-hidden md:grid-cols-2 md:divide-x md:divide-y-0">
                    {/* Top Killers */}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 border-b border-white/[0.08] px-4 py-3">
                        <Crown className="h-3.5 w-3.5 text-zinc-400" />
                        <h4 className="text-[13.5px] font-semibold text-zinc-100">
                          {isEs ? "Más bajas" : "Top killers"}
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
                          {isEs ? "Más fama por bajas" : "Top kill fame"}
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
                                {p.kills} {isEs ? "bajas" : "kills"} · {p.deaths}{" "}
                                {isEs ? "muertes" : "deaths"}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </section>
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
  const timeInfo = formatHumanTimestamp(battleTime(battle), language);
  const sides = battle.matchup_label.split(/\s+vs\s+/i);
  const entityTone = {
    tagClassName: "font-medium text-zinc-400",
    nameClassName: selected
      ? "font-semibold text-white"
      : "font-semibold text-zinc-200",
  };
  return (
    <button
      type="button"
      onClick={() => setSelectedBattleId(battle.id)}
      aria-pressed={selected}
      className={`pandora-press pandora-sunlight-hover wl-defer [contain-intrinsic-block-size:auto_84px] relative flex w-full flex-col gap-1.5 px-4 py-3.5 text-left 2xl:px-5 2xl:py-4 ${
        selected ? "pandora-sunlight-active bg-white/[0.07]" : ""
      }`}
    >
      <span
        aria-hidden="true"
        className="wl-slide absolute inset-y-0 left-0 w-[2px] bg-zinc-100"
        style={{ transform: selected ? "scaleY(1)" : "scaleY(0)" }}
      />

      <div className="min-w-0 w-full space-y-0.5" title={battle.matchup_label}>
        <div className="flex w-full items-center justify-between gap-2">
          <span
            className={`min-w-0 flex-1 truncate text-[14.5px] leading-snug font-semibold tracking-[-0.02em] ${
              selected ? "text-white" : "text-zinc-200"
            }`}
          >
            {renderStyledEntityLabel(sides[0] ?? battle.matchup_label, entityTone)}
          </span>
          <span
            title={timeInfo.exactUtc}
            className="tabular-nums shrink-0 text-[11px] text-zinc-400"
          >
            {timeInfo.label}
          </span>
        </div>
        {sides.length > 1 && (
          <div
            className={`w-full truncate text-[14px] leading-snug font-semibold tracking-[-0.02em] ${
              selected ? "text-white" : "text-zinc-200"
            }`}
          >
            <span className="mr-1.5 text-[12px] font-normal text-zinc-400">
              vs
            </span>
            {renderStyledEntityLabel(sides.slice(1).join(" vs "), entityTone)}
          </div>
        )}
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
  playerName,
  setInspecting,
}: {
  ev: BattleNotableKill;
  language: Language;
  playerName?: string | null;
  setInspecting: (id: number) => void;
}) {
  const isEs = language === "es";
  const isPlayerDeath = Boolean(
    playerName &&
      ev.victim_name.trim().toLowerCase() === playerName.trim().toLowerCase(),
  );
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
      className="wl-defer [contain-intrinsic-block-size:auto_60px] pandora-sunlight-hover relative pandora-press group flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left focus-visible:outline-offset-[-2px] motion-safe:hover:[transform:translateY(-1px)] 2xl:gap-3 2xl:px-4"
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

        {isPlayerDeath ? (
          <img
            src="/assets/icons/albion/CURSOR_execute_crystal.png"
            alt=""
            width={18}
            height={18}
            draggable={false}
            className="size-[18px] shrink-0 object-contain"
          />
        ) : (
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}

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
      className={` ${ownGuild ? "bg-white/[0.07]" : "hover:bg-white/[0.05]"}`}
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
            <span className="text-[15px] break-normal 2xl:text-base font-semibold text-zinc-100">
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
              · {isEs ? "Tu gremio" : "Your guild"}
            </span>
          )}
        </div>
      </td>
      <td className="tabular-nums whitespace-nowrap px-3.5 py-3.5 text-right text-zinc-300">
        {g.players}
      </td>
      <td className={`whitespace-nowrap px-3.5 py-3.5 text-right font-semibold ${g.kills > 0 ? "text-[#52B788]" : "text-zinc-400"}`}>
        {g.kills}
      </td>
      <td className={`whitespace-nowrap px-3.5 py-3.5 text-right font-semibold ${g.deaths > 0 ? "text-[#D9535F]" : "text-zinc-400"}`}>
        {g.deaths}
      </td>
      <td className={`whitespace-nowrap px-3.5 py-3.5 text-right font-semibold ${g.kills > g.deaths ? "text-[#52B788]" : g.kills < g.deaths ? "text-[#D9535F]" : "text-zinc-100"}`}>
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
