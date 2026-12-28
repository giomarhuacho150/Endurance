import { useDismissLayer } from "../lib/shortcuts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Coins,
  Copy,
  Eye,
  History,
  MapPin,
  ShieldAlert,
  Skull,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { PartyWorkspace } from "../components/PartyWorkspace";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import {
  CombatLootSession,
  EndSessionButton,
} from "../components/CombatLootSession";
import {
  auditPendingReturns,
  reviewPartyChest,
  auditPeriods,
  firstPartyPickup,
  observeParty,
  parseAuditLog,
  pickupsSince,
  type AuditPeriod,
  type AuditWindow,
} from "../lib/partyAudit";
import type { SplitChestSnapshot } from "../components/SplitChest";
import { LootSplitStudio } from "../components/LootSplitStudio";
import {
  ReceiptExportActions,
  SplitSummaryCard,
} from "../components/SplitReceiptPreview";
import { InlineEmptyState, Panel, SubTabBar } from "../components/ui";
import {
  activityLabel,
  formatCompactSilver,
  formatSilver,
  TEXT,
} from "../lib/i18n";
import {
  formatReceiptDiscordText,
  pingRecordToCardData,
  type ReceiptMissingPlayer,
} from "../lib/splitReceipt";
import {
  hasLiveSessionActivity,
  loadLiveSession,
  normalizeLiveSession,
  saveLiveSession,
  subscribeCombatLootUpdates,
  subscribeListenerStatus,
  subscribeLiveSessionUpdates,
  type LiveSessionState,
} from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  ActivityProfile,
  AlbionServer,
  AuditItemRecord,
  AuditReport,
  ChestParseResult,
  CombatLootLiveUpdate,
  DeathLossEntry,
  GuildProfile,
  Language,
  ListenerStatusPayload,
  ManualResolution,
  PingSplitRecord,
  PlayerProfileSnapshot,
  SuspiciousWithdrawal,
} from "../types/pandora";

interface CombatLootViewProps {
  language: Language;
  server?: AlbionServer;
  activeProfile: GuildProfile | null;
  playerSnapshot: PlayerProfileSnapshot | null;
  onOpenSettings?: () => void;
  onAuditReady?: (summary: {
    totalPlayers: number;
    missingPlayers: number;
  }) => void;
  onNotify: (msg: string) => void;
}

type CombatLootSubTab = "solo" | "party";

type RowFilter = "all" | "missing" | "clear";

const ACTIVITIES: ActivityProfile[] = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
];

// Keep the six serialized activity profiles used by split history.
function partyActivityLabel(activity: ActivityProfile, language: Language) {
  switch (activity) {
    case "static_dungeon":
      return language === "es" ? "Mazmorra grupal" : "Group dungeon";
    case "ganking":
      return "Roaming";
    case "zvz":
      return "CTA";
    default:
      return activityLabel(activity, language);
  }
}

function formatLootName(name: string, enchantment: number): string {
  const clean = name.trimEnd();
  return enchantment > 0 && !clean.endsWith(`.${enchantment}`)
    ? `${clean} .${enchantment}`
    : clean;
}

function buildItemIdWithEnchant(
  baseId: string | null | undefined,
  enchantment: number,
): string {
  const clean = (baseId ?? "").trim().toUpperCase();
  if (!clean) return "";
  if (enchantment > 0 && !clean.includes("@") && !clean.includes("_LEVEL")) {
    return `${clean}@${enchantment}`;
  }
  return clean;
}

interface UnifiedPlayerRow {
  playerName: string;
  lootedItems: AuditItemRecord[];
  depositedItems: AuditItemRecord[];
  missingItems: AuditItemRecord[];
  withdrawals: SuspiciousWithdrawal[];
  totalLooted: number;
  totalDeposited: number;
  totalMissing: number;
  missingSilver: number;
  hasIssue: boolean;
}

function currentUtcHourHHMM(): string {
  const hh = String(new Date().getUTCHours()).padStart(2, "0");
  return `${hh}:00`;
}

function shiftUtcHHMM(hhmm: string, deltaHours: number): string {
  const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  const h = match ? Number(match[1]) : new Date().getUTCHours();
  const m = match ? Number(match[2]) : 0;
  const nextH = (((h + deltaHours) % 24) + 24) % 24;
  return `${String(nextH).padStart(2, "0")}:${String(Math.min(59, Math.max(0, m))).padStart(2, "0")}`;
}

function buildDefaultSessionTitle(
  act: ActivityProfile,
  lang: Language,
  utcHHMM: string,
  note?: string,
): string {
  const base = `${partyActivityLabel(act, lang)} · ${utcHHMM} UTC`;
  const cleanNote = (note ?? "").trim();
  return cleanNote ? `${base} · ${cleanNote}` : base;
}

export function CombatLootView({
  language,
  server,
  activeProfile,
  playerSnapshot,
  onOpenSettings,
  onAuditReady,
  onNotify,
}: CombatLootViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [subTab, setSubTab] = useState<CombatLootSubTab>("solo");

  // ── TAB 1: Individual (Live Personal Farming Session) ─────────────────────
  const [session, setSession] = useState<LiveSessionState>(() =>
    loadLiveSession(),
  );
  const [listenerStatus, setListenerStatus] =
    useState<ListenerStatusPayload | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const sessionRef = useRef<LiveSessionState>(session);
  sessionRef.current = session;

  useEffect(() => {
    const timer = setTimeout(() => {
      saveLiveSession(session);
    }, 1000);
    return () => clearTimeout(timer);
  }, [session]);

  useEffect(() => {
    return () => {
      saveLiveSession(sessionRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getLiveSessionState()
      .then((snap) => {
        if (active && snap) setSession(normalizeLiveSession(snap));
      })
      .catch(() => {
        /* ignore outside desktop runtime */
      });
    api
      .getListenerStatus()
      .then((st) => {
        if (active) setListenerStatus(st);
      })
      .catch(() => {
        /* ignore outside desktop runtime */
      });

    let unlistenSession = () => {};
    let unlistenStatus = () => {};
    void subscribeLiveSessionUpdates((next) => {
      if (active) setSession(next);
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenSession = fn;
      }
    });
    void subscribeListenerStatus((next) => {
      if (active) setListenerStatus(next);
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenStatus = fn;
      }
    });

    return () => {
      active = false;
      unlistenSession();
      unlistenStatus();
    };
  }, []);

  useEffect(() => {
    if (
      subTab !== "solo" ||
      session.status !== "active" ||
      !session.startedAt
    ) {
      return;
    }
    setNowMs(Date.now());
    let timer: ReturnType<typeof setInterval> | null = null;
    const startTick = () => {
      if (timer !== null) return;
      timer = setInterval(() => setNowMs(Date.now()), 1_000);
    };
    const stopTick = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        setNowMs(Date.now());
        startTick();
      } else {
        stopTick();
      }
    };
    if (document.visibilityState === "visible") {
      startTick();
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopTick();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [subTab, session.status, session.startedAt]);

  function handleSessionEnded(
    snap: Awaited<ReturnType<typeof api.resetLiveSession>>,
  ) {
    setSession(normalizeLiveSession(snap.session));
    setListenerStatus(snap.listener_status);
    setLiveCombatLoot(snap.combat_loot);
  }

  const isSessionActive =
    session.status === "active" || listenerStatus?.state === "connected";
  const needsPermission =
    listenerStatus?.state === "permission_required" ||
    listenerStatus?.state === "error";
  const isListenerDisabled = listenerStatus?.state === "disabled";
  const effectiveElapsedMs =
    isSessionActive && session.startedAt
      ? Math.max(session.elapsedMs, nowMs - session.startedAt)
      : session.elapsedMs;
  const sessionHasData = hasLiveSessionActivity(session);

  // ── TAB 2: Grupo (Party & Reparto) ────────────────────────────────────────
  const initialActivity: ActivityProfile =
    activeProfile?.economy.default_activity ?? "world_boss";
  const initialUtcHHMM = useMemo(() => currentUtcHourHHMM(), []);
  const [activity, setActivity] = useState<ActivityProfile>(initialActivity);
  const [sessionUtcHHMM, setSessionUtcHHMM] = useState<string>(initialUtcHHMM);
  const [sessionNote, setSessionNote] = useState<string>("");
  const [timePreset, setTimePreset] = useState<AuditPeriod>("session");
  const [manualSinceUtc, setManualSinceUtc] = useState(initialUtcHHMM);
  const [detail, setDetail] = useState<"audit" | "history" | null>(null);

  const [rawChestLog, setRawChestLog] = useState("");
  const [chestPreview, setChestPreview] = useState<ChestParseResult | null>(
    null,
  );
  const [deathLosses, setDeathLosses] = useState<DeathLossEntry[]>([]);
  const [resolutions, setResolutions] = useState<ManualResolution[]>([]);
  const [party, setParty] = useState<{
    live: CombatLootLiveUpdate;
    history: ReturnType<typeof observeParty>;
  }>();
  const setLiveCombatLoot = useCallback((live: CombatLootLiveUpdate) => {
    setParty({ live, history: observeParty(live) });
  }, []);
  const liveCombatLoot = party?.live ?? null;
  const partyHistory = party?.history;

  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);

  const [resolvedIcons, setResolvedIcons] = useState<Record<string, string>>(
    {},
  );
  const resolvingRef = useRef<Set<string>>(new Set());

  const [rowFilter, setRowFilter] = useState<RowFilter>("all");
  const [chestModalOpen, setChestModalOpen] = useState(false);
  const [split, setSplit] = useState<{
    names: string[];
    silver: number;
    locked: boolean;
    chest: SplitChestSnapshot;
    missing: ReceiptMissingPlayer[];
  } | null>(null);
  useDismissLayer(chestModalOpen, () => setChestModalOpen(false));
  const studioOpen = split !== null;
  const [busy, setBusy] = useState(false);
  const [enablingCapture, setEnablingCapture] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const [pingHistory, setPingHistory] = useState<PingSplitRecord[]>([]);
  const [pingFilter, setPingFilter] = useState<"all" | ActivityProfile>("all");
  const [viewingPing, setViewingPing] = useState<PingSplitRecord | null>(null);
  useDismissLayer(!!viewingPing, () => setViewingPing(null));
  const [copiedPingId, setCopiedPingId] = useState<string | null>(null);

  const contentTitle = useMemo(
    () =>
      buildDefaultSessionTitle(activity, language, sessionUtcHHMM, sessionNote),
    [activity, language, sessionUtcHHMM, sessionNote],
  );

  function applySessionUtcHour(nextHHMM: string) {
    const clean = nextHHMM.trim();
    if (!/^\d{2}:\d{2}$/.test(clean)) return;
    setSessionUtcHHMM(clean);
    setTimePreset("manual");
    setManualSinceUtc(clean);
  }

  useEffect(() => {
    let active = true;
    api
      .listPingSplits(null, 200)
      .then((records) => {
        if (active) setPingHistory(records);
      })
      .catch(() => {
        /* ignore outside Tauri */
      });

    let receivedLive = false;
    api
      .getCombatLootLiveState()
      .then((snap) => {
        if (active && !receivedLive) setLiveCombatLoot(snap);
      })
      .catch(() => {
        /* ignore outside Tauri */
      });

    let unlistenLive = () => {};
    void subscribeCombatLootUpdates((next) => {
      receivedLive = true;
      if (active) setLiveCombatLoot(next);
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenLive = fn;
      }
    });

    return () => {
      active = false;
      unlistenLive();
    };
  }, [setLiveCombatLoot]);

  // Photon membership is authoritative. A pasted chest may contain former
  // members or other guild players and must never change this roster.
  const partyRows = useMemo(() => {
    if (!liveCombatLoot?.in_party) return [];
    return liveCombatLoot.party_members.map((member) => ({
      member,
      quantity: member.looted_items.reduce(
        (sum, item) => sum + item.quantity,
        0,
      ),
      silver:
        member.estimated_silver ??
        member.looted_items.reduce(
          (sum, item) => sum + item.quantity * item.estimated_unit_value,
          0,
        ),
    }));
  }, [liveCombatLoot]);
  const partyCount = partyRows.length;
  const partySilver =
    liveCombatLoot?.party_total_loot_silver ??
    partyRows.reduce((sum, row) => sum + row.silver, 0);

  const partyMembers = useMemo(
    () => partyRows.map(({ member }) => member),
    [partyRows],
  );
  const liveLootSignature = useMemo(
    () =>
      partyMembers
        .flatMap((member) =>
          member.looted_items.map(
            (item) =>
              `${member.player_name}:${item.item_id}:${item.quality}:${item.quantity}:${item.estimated_unit_value}`,
          ),
        )
        .join("\n"),
    [partyMembers],
  );

  const firstPickup = useMemo(
    () => partyHistory?.first ?? firstPartyPickup(partyMembers, []),
    [partyMembers, partyHistory],
  );
  const activeTimeFilter = useMemo<AuditWindow>(
    () => ({
      period:
        timePreset === "session" && firstPickup === null ? "all" : timePreset,
      time: manualSinceUtc.trim(),
      first: firstPickup,
    }),
    [timePreset, manualSinceUtc, firstPickup],
  );

  const recomputeContent = useCallback(
    async (params: {
      chestRaw: string;
      deaths: DeathLossEntry[];
      manualRes: ManualResolution[];
      filter: AuditWindow;
    }) => {
      const hasChest = params.chestRaw.trim().length > 0;
      if (!hasChest) {
        setChestPreview(null);
        setAuditReport(null);
        return;
      }

      setBusy(true);
      try {
        const chestRes = await parseAuditLog(params.chestRaw, params.filter);
        setChestPreview(chestRes);

        const stamp = chestRes.time_filter?.window_start_utc;
        const report = await reviewPartyChest(
          chestRes,
          {
            members:
              stamp && params.filter.period !== "session"
                ? pickupsSince(
                    partyMembers,
                    partyHistory?.feed ?? [],
                    Date.parse(stamp.replace(" ", "T") + "Z"),
                  )
                : partyMembers,
            deaths: params.deaths,
            resolutions: params.manualRes,
            guild: activeProfile?.members ?? [],
          },
          language,
        );
        setAuditReport(report);
        if (report.players.length > 0 && onAuditReady) {
          const missingPlayers = report.players.filter(
            (p) => p.total_missing > 0 || p.suspicious_withdrawals_count > 0,
          ).length;
          onAuditReady({
            totalPlayers: report.players.length,
            missingPlayers,
          });
        }
      } catch (err) {
        onNotify(String(err));
      } finally {
        setBusy(false);
      }
    },
    [
      activeProfile?.members,
      onAuditReady,
      onNotify,
      partyMembers,
      partyHistory,
      language,
    ],
  );

  useEffect(() => {
    if (!rawChestLog.trim()) {
      setAuditReport(null);
      return;
    }
    const timer = setTimeout(() => {
      void recomputeContent({
        chestRaw: rawChestLog,
        deaths: deathLosses,
        manualRes: resolutions,
        filter: activeTimeFilter,
      });
    }, 150);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTimeFilter, liveLootSignature]);

  useEffect(() => {
    if (!auditReport) return;
    const missingNames = new Set<string>();
    for (const item of auditReport.items) {
      if (item.item_id) continue;
      const key = item.item_name.trim().toLowerCase();
      if (!key || resolvedIcons[key] || resolvingRef.current.has(key)) continue;
      missingNames.add(item.item_name.trim());
    }
    if (missingNames.size === 0) return;

    let cancelled = false;
    void (async () => {
      const additions: Record<string, string> = {};
      for (const name of missingNames) {
        const key = name.toLowerCase();
        resolvingRef.current.add(key);
        try {
          const hits = await api.searchMarketCatalog(name, null, 1);
          if (hits[0]?.item_id) {
            additions[key] = hits[0].item_id;
          }
        } catch {
          /* ignore */
        }
      }
      if (!cancelled && Object.keys(additions).length > 0) {
        setResolvedIcons((prev) => ({ ...prev, ...additions }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [auditReport, resolvedIcons]);

  // Global Ctrl+V listener when on Grupo tab and not focused inside an editable field
  useEffect(() => {
    if (subTab !== "party") return;
    function handleWindowPaste(e: ClipboardEvent) {
      if (chestModalOpen || studioOpen || viewingPing) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      e.preventDefault();
      setDetail("audit");
      setRawChestLog(text);
      void recomputeContent({
        chestRaw: text,
        deaths: deathLosses,
        manualRes: resolutions,
        filter: activeTimeFilter,
      });
      onNotify(isEs ? "Cofre pegado y revisado." : "Chest pasted and checked.");
    }
    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [
    subTab,
    chestModalOpen,
    studioOpen,
    viewingPing,
    deathLosses,
    resolutions,
    activeTimeFilter,
    recomputeContent,
    onNotify,
    isEs,
  ]);

  async function handleQuickPasteChest() {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim().length > 0) {
        setDetail("audit");
        setRawChestLog(text);
        await recomputeContent({
          chestRaw: text,
          deaths: deathLosses,
          manualRes: resolutions,
          filter: activeTimeFilter,
        });
        onNotify(
          isEs
            ? "Cofre pegado desde el portapapeles."
            : "Chest pasted from clipboard.",
        );
        return;
      }
    } catch {
      /* fallback to paste drawer */
    }
    setChestModalOpen(true);
  }

  async function handleApplyChestModal() {
    setChestModalOpen(false);
    setDetail("audit");
    await recomputeContent({
      chestRaw: rawChestLog,
      deaths: deathLosses,
      manualRes: resolutions,
      filter: activeTimeFilter,
    });
  }

  function handleClearContent() {
    const freshHHMM = currentUtcHourHHMM();
    setSessionUtcHHMM(freshHHMM);
    setDetail(null);
    setTimePreset("session");
    setManualSinceUtc(freshHHMM);
    setSessionNote("");
    setRawChestLog("");
    setChestPreview(null);
    setDeathLosses([]);
    setResolutions([]);
    setAuditReport(null);
    setRowFilter("all");
  }

  async function handleResolveItem(item: AuditItemRecord) {
    const nextRes: ManualResolution[] = [
      ...resolutions,
      {
        player: item.player_name,
        item_key: item.item_key,
        quantity: item.quantity_missing,
        note: isEs ? "Devuelto" : "Returned",
      },
    ];
    setResolutions(nextRes);
    await recomputeContent({
      chestRaw: rawChestLog,
      deaths: deathLosses,
      manualRes: nextRes,
      filter: activeTimeFilter,
    });
  }

  async function handleMarkLostOnDeath(item: AuditItemRecord) {
    const nextDeaths: DeathLossEntry[] = [
      ...deathLosses,
      {
        player: item.player_name,
        item_id: item.item_id,
        item_name: item.item_name,
        enchantment: item.enchantment,
        quantity: item.quantity_missing,
        kill_event_id: null,
      },
    ];
    setDeathLosses(nextDeaths);
    await recomputeContent({
      chestRaw: rawChestLog,
      deaths: nextDeaths,
      manualRes: resolutions,
      filter: activeTimeFilter,
    });
  }

  const resolveIconForItem = useCallback(
    (item: AuditItemRecord): string => {
      if (item.item_id) {
        return buildItemIdWithEnchant(item.item_id, item.enchantment);
      }
      const lookedUp = resolvedIcons[item.item_name.trim().toLowerCase()];
      if (lookedUp) {
        return buildItemIdWithEnchant(lookedUp, item.enchantment);
      }
      return "";
    },
    [resolvedIcons],
  );

  const playerRows = useMemo<UnifiedPlayerRow[]>(() => {
    const itemsByPlayer = new Map<string, AuditItemRecord[]>();
    const withdrawalsByPlayer = new Map<string, SuspiciousWithdrawal[]>();
    const rows: UnifiedPlayerRow[] = [];

    if (auditReport) {
      for (const item of auditReport.items) {
        const key = item.player_name.toLowerCase();
        const arr = itemsByPlayer.get(key) ?? [];
        arr.push(item);
        itemsByPlayer.set(key, arr);
      }

      for (const w of auditReport.suspicious_withdrawals) {
        const key = w.player_name.toLowerCase();
        const arr = withdrawalsByPlayer.get(key) ?? [];
        arr.push(w);
        withdrawalsByPlayer.set(key, arr);
      }

      for (const p of auditReport.players) {
        const key = p.player_name.toLowerCase();
        const items = itemsByPlayer.get(key) ?? [];
        const withdrawals = withdrawalsByPlayer.get(key) ?? [];
        const lootedItems = items.filter((i) => i.quantity_looted > 0);
        const depositedItems = items.filter((i) => i.quantity_deposited > 0);
        const missingItems = items.filter((i) => i.quantity_missing > 0);
        const hasIssue = p.total_missing > 0 || withdrawals.length > 0;

        rows.push({
          playerName: p.player_name,
          lootedItems,
          depositedItems,
          missingItems,
          withdrawals,
          totalLooted: p.total_looted,
          totalDeposited: p.total_deposited,
          totalMissing: p.total_missing,
          missingSilver: p.estimated_missing_silver,
          hasIssue,
        });
      }
    }

    return rows.sort((a, b) => b.missingSilver - a.missingSilver);
  }, [auditReport]);

  const visibleRows = useMemo(() => {
    if (rowFilter === "missing") return playerRows.filter((r) => r.hasIssue);
    if (rowFilter === "clear") return playerRows.filter((r) => !r.hasIssue);
    return playerRows;
  }, [playerRows, rowFilter]);

  const activeChestSilver = useMemo(() => {
    if (auditReport) {
      const depositedSum = auditReport.items.reduce(
        (sum, item) =>
          sum + item.quantity_deposited * item.estimated_unit_value,
        0,
      );
      if (depositedSum > 0) return depositedSum;
      const lootedSum = auditReport.items.reduce(
        (sum, item) => sum + item.quantity_looted * item.estimated_unit_value,
        0,
      );
      if (lootedSum > 0) return lootedSum;
    }
    return 0;
  }, [auditReport]);

  const missingPlayersAlert = useMemo(
    () => (auditReport ? auditPendingReturns(auditReport, partyMembers) : []),
    [auditReport, partyMembers],
  );

  const filterSummary = chestPreview?.time_filter ?? null;
  const filteredPings = useMemo(() => {
    if (pingFilter === "all") return pingHistory;
    return pingHistory.filter((p) => p.activity_type === pingFilter);
  }, [pingHistory, pingFilter]);

  const totalFilteredPingSilver = useMemo(
    () => filteredPings.reduce((sum, p) => sum + p.net_chest_silver, 0),
    [filteredPings],
  );

  async function handleEnableLiveDetection() {
    if (needsPermission && onOpenSettings) {
      onOpenSettings();
      return;
    }
    setEnablingCapture(true);
    try {
      const next = await api.configureLiveCapture({
        enabled: true,
        adapter_id: listenerStatus?.adapter_id ?? null,
        debug_log_enabled: listenerStatus?.debug_log_enabled ?? false,
      });
      setListenerStatus(next);
      if (
        (next.state === "permission_required" || next.state === "error") &&
        onOpenSettings
      ) {
        onOpenSettings();
      } else {
        onNotify(
          isEs ? "Detección en vivo activada." : "Live detection enabled.",
        );
      }
    } catch (err) {
      if (onOpenSettings) {
        onOpenSettings();
      } else {
        onNotify(String(err));
      }
    } finally {
      setEnablingCapture(false);
    }
  }

  async function copySummary(lines: string[]) {
    if (!(await copyToClipboard(lines.join("\n")))) return;
    setCopiedSummary(true);
    onNotify(t.copied);
    setTimeout(() => setCopiedSummary(false), 1800);
  }

  function copyLiveSummary() {
    return copySummary([
      contentTitle,
      ...partyRows.map(
        ({ member, silver }) =>
          `${member.player_name} · ${formatSilver(member.damage, language)} ${isEs ? "de daño" : "damage"} · ${formatSilver(member.healing, language)} ${isEs ? "de curación" : "healing"} · ${formatSilver(silver, language)} ${isEs ? "plata" : "silver"}`,
      ),
      `Total · ${formatSilver(partySilver, language)} ${isEs ? "plata" : "silver"}`,
    ]);
  }

  async function handleCopyPartySummary() {
    if (playerRows.length === 0) return;

    const ranked = [...playerRows]
      .map((row) => {
        const lootedSilver = row.lootedItems.reduce(
          (sum, it) => sum + it.quantity_looted * it.estimated_unit_value,
          0,
        );
        const depositedSilver = row.depositedItems.reduce(
          (sum, it) => sum + it.quantity_deposited * it.estimated_unit_value,
          0,
        );
        const displaySilver = lootedSilver > 0 ? lootedSilver : depositedSilver;
        const itemCount =
          row.totalLooted > 0 ? row.totalLooted : row.totalDeposited;
        return { row, displaySilver, itemCount };
      })
      .sort((a, b) => {
        if (b.displaySilver !== a.displaySilver) {
          return b.displaySilver - a.displaySilver;
        }
        if (b.itemCount !== a.itemCount) return b.itemCount - a.itemCount;
        return a.row.playerName.localeCompare(b.row.playerName);
      });

    const currency = isEs ? "plata" : "silver";
    const lines: string[] = [
      `**${isEs ? "Resumen de botín" : "Party loot summary"} · ${contentTitle}**`,
    ];

    ranked.forEach(({ row, displaySilver, itemCount }, idx) => {
      const itemLabel =
        itemCount === 1
          ? isEs
            ? "1 objeto"
            : "1 item"
          : isEs
            ? `${itemCount} objetos`
            : `${itemCount} items`;
      const parts: string[] = [];
      if (itemCount > 0) parts.push(itemLabel);
      if (displaySilver > 0) {
        parts.push(
          `~${formatCompactSilver(displaySilver, language)} ${currency}`,
        );
      }
      if (row.totalMissing > 0) {
        const missingNote =
          row.missingSilver > 0
            ? `${isEs ? "Faltan" : "Missing"} ${row.totalMissing} (~${formatCompactSilver(row.missingSilver, language)} ${currency})`
            : `${isEs ? "Faltan" : "Missing"} ${row.totalMissing}`;
        parts.push(missingNote);
      } else if (row.withdrawals.length > 0) {
        const wdTotal = row.withdrawals.reduce(
          (s, w) => s + w.net_withdrawn,
          0,
        );
        parts.push(
          isEs
            ? `Retiros sin devolver: ${wdTotal}`
            : `Unreturned withdrawals: ${wdTotal}`,
        );
      } else if (itemCount > 0) {
        parts.push(isEs ? "Al día" : "All clear");
      }

      const detail = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
      lines.push(`${idx + 1}. ${row.playerName}${detail}`);
    });

    if (activeChestSilver > 0) {
      lines.push(
        `${isEs ? "Total estimado" : "Estimated total"}: ${formatSilver(activeChestSilver, language)} ${currency}`,
      );
    }

    await copySummary(lines);
  }

  function openSplit(fromParty: boolean) {
    // Freeze the handoff so later pickups or departures cannot edit an open split.
    const names =
      fromParty || partyMembers.length
        ? partyMembers.map((member) => member.player_name)
        : playerRows.map((row) => row.playerName);
    setSplit({
      names,
      chest: {
        members: partyMembers,
        feed: partyHistory?.feed ?? [],
        activity,
        raw: rawChestLog,
        filter: activeTimeFilter,
        deaths: deathLosses,
        resolutions,
        guild: activeProfile?.members ?? [],
      },
      locked: fromParty && partySilver > 0,
      silver: fromParty ? partySilver : activeChestSilver,
      missing: fromParty
        ? missingPlayersAlert.filter((p) =>
            names.some((n) => n.toLowerCase() === p.playerName.toLowerCase()),
          )
        : missingPlayersAlert,
    });
  }

  function handleSplitSaved(record: PingSplitRecord) {
    setPingHistory((prev) => {
      const idx = prev.findIndex((item) => item.id === record.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = record;
        return next;
      }
      return [record, ...prev];
    });
  }

  async function handleCopyPingText(record: PingSplitRecord) {
    const receiptText = formatReceiptDiscordText(
      pingRecordToCardData(record),
      language,
    );
    const ok = await copyToClipboard(receiptText);
    if (!ok) return;
    onNotify(t.copied);
    setCopiedPingId(record.id);
    setTimeout(() => {
      setCopiedPingId((curr) => (curr === record.id ? null : curr));
    }, 1800);
  }

  async function handleDeletePing(id: string) {
    try {
      await api.deletePingSplit(id);
    } catch {
      /* ignore outside Tauri */
    }
    setPingHistory((prev) => prev.filter((item) => item.id !== id));
    if (viewingPing?.id === id) {
      setViewingPing(null);
    }
    onNotify(isEs ? "Pago eliminado." : "Payout deleted.");
  }

  const activeZone = liveCombatLoot?.zone_name ?? session.zoneName;
  const inParty = liveCombatLoot?.in_party === true;

  function renderLiveStatusCluster(showSoloReset: boolean) {
    return (
      <div className="flex items-center gap-3">
        {!showSoloReset && (
          <>
            {detail && (
              <button
                type="button"
                className="wl-btn-secondary flex items-center gap-1 rounded-md px-3 py-1.5 text-xs"
                onClick={() => setDetail(null)}
              >
                <ChevronLeft size={14} />
                {isEs ? "Volver al grupo" : "Back to party"}
              </button>
            )}
            {inParty && detail && (
              <button
                type="button"
                className="wl-gold-action flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                onClick={() => openSplit(true)}
              >
                <Coins size={14} />
                {isEs ? "Repartir botín" : "Split loot"}
              </button>
            )}
            {inParty && !detail && (
              <button
                type="button"
                onClick={() => void copyLiveSummary()}
                className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white"
              >
                {copiedSummary ? <Check size={14} /> : <Copy size={14} />}
                {isEs ? "Copiar resumen" : "Copy summary"}
              </button>
            )}
            {auditReport && detail !== "audit" && (
              <button
                type="button"
                className="flex items-center gap-1.5 text-xs text-zinc-300 hover:text-white"
                onClick={() => setDetail("audit")}
              >
                <Eye size={14} />
                {isEs ? "Revisar cofre" : "Review chest"}
              </button>
            )}
            {detail !== "history" && (
              <button
                type="button"
                className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white"
                onClick={() => setDetail("history")}
              >
                <History size={14} />
                {isEs ? "Historial" : "History"}
              </button>
            )}
            {(inParty || chestPreview) && (
              <EndSessionButton
                session={session}
                elapsedMs={effectiveElapsedMs}
                language={language}
                clearAudit
                onNotify={onNotify}
                onEnded={(snap) => {
                  handleSessionEnded(snap);
                  handleClearContent();
                }}
              />
            )}
          </>
        )}

        {(showSoloReset || inParty || detail) && (
          <>
            {needsPermission && onOpenSettings ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-3 py-1 text-[12px]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" />
                <span>{isEs ? "Activar detección" : "Enable detection"}</span>
              </button>
            ) : (
              <span
                className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-[12px] font-medium ${
                  isSessionActive
                    ? "border-[#52B788]/30 bg-[#52B788]/10 text-[#52B788]"
                    : "border-white/[0.08] bg-[#111114] text-zinc-400"
                }`}
              >
                <span
                  className={`inline-flex h-2 w-2 rounded-full ${
                    isSessionActive
                      ? "bg-[#52B788] ring-2 ring-[#52B788]/25"
                      : isListenerDisabled
                        ? "bg-zinc-600"
                        : "bg-zinc-400"
                  }`}
                />
                <span>
                  {isSessionActive
                    ? t.homeInMatch
                    : needsPermission
                      ? isEs
                        ? "Activar detección"
                        : "Enable detection"
                      : isListenerDisabled
                        ? t.homeDetectionPaused
                        : t.homeWaitingAlbion}
                </span>
              </span>
            )}
          </>
        )}
        {showSoloReset && sessionHasData && (
          <EndSessionButton
            session={session}
            elapsedMs={effectiveElapsedMs}
            language={language}
            onEnded={handleSessionEnded}
            onNotify={onNotify}
          />
        )}
      </div>
    );
  }

  function renderStandby() {
    const connected =
      !needsPermission &&
      !isListenerDisabled &&
      (liveCombatLoot?.connected ?? isSessionActive);
    return (
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.96fr)_minmax(0,1.04fr)] gap-5 pt-5">
        <section className="relative flex flex-col justify-end overflow-hidden rounded-xl border border-white/[0.08] bg-[#111114] p-[clamp(24px,3vw,60px)]">
          <img
            alt=""
            src="/assets/banners/banner-26.jpg"
            className="absolute inset-0 h-full w-full object-cover object-[30%_center] opacity-70 grayscale-[85%]"
          />
          <div className="absolute inset-0 bg-linear-to-b from-[#09090B]/65 via-[#111114]/15 to-[#111114] to-85%" />
          <div className="relative mb-auto flex items-center justify-between gap-4 text-xs font-medium text-zinc-100">
            <span className="inline-flex shrink-0 items-center gap-2 rounded-full bg-[#09090B]/85 px-3 py-2">
              <span
                className={`h-2 w-2 rounded-full ${connected ? "bg-[#52B788]" : "bg-zinc-500"}`}
              />
              {connected
                ? t.homeInMatch
                : isListenerDisabled || needsPermission
                  ? t.homeDetectionPaused
                  : t.homeWaitingAlbion}
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              <MapPin size={15} className="shrink-0" />
              <span className="truncate">
                {activeZone || (isEs ? "Sin zona" : "No zone")}
              </span>
            </span>
          </div>
          <div className="relative">
            <Users size={30} strokeWidth={1.5} className="mb-4 text-zinc-300" />
            <h2 className="text-[clamp(26px,2.25vw,40px)] font-semibold leading-tight">
              {isEs
                ? "Esperando grupo en Albion"
                : "Waiting for a party in Albion"}
            </h2>
            <p className="mt-3 text-[13px] text-zinc-400 2xl:text-[15px]">
              {isEs
                ? "Al unirte, verás el daño, la curación y el botín de cada jugador."
                : "Join a party to track each player’s damage, healing and loot."}
            </p>
            {(isListenerDisabled || needsPermission) && (
              <button
                type="button"
                disabled={enablingCapture}
                onClick={() => void handleEnableLiveDetection()}
                className="wl-btn-secondary mt-5 rounded-lg px-4 py-2 text-[13px]"
              >
                {isEs ? "Activar detección" : "Enable detection"}
              </button>
            )}
          </div>
        </section>
        {renderChestControls(true)}
      </div>
    );
  }

  function renderChestControls(expanded: boolean) {
    const field =
      "flex min-w-0 flex-col gap-2 text-xs font-medium text-zinc-400";
    const height = expanded ? "h-11 2xl:h-12" : "h-9";
    const pasteLabel = isEs ? "Pegar cofre" : "Paste chest";
    return (
      <section
        className={
          expanded
            ? "flex flex-col justify-center gap-[clamp(24px,4vh,52px)] rounded-xl border border-white/[0.08] bg-[#111114] p-[clamp(24px,3vw,60px)]"
            : "flex shrink-0 items-center gap-3 pt-4"
        }
      >
        {expanded && (
          <div className="border-b border-white/[0.08] pb-6">
            <h2 className="text-[clamp(22px,1.7vw,32px)] font-semibold leading-tight">
              {isEs
                ? "Reparto y revisión rápida de cofre"
                : "Loot split and quick chest review"}
            </h2>
            <p className="mt-2 text-[13px] text-zinc-400 2xl:text-sm">
              {isEs
                ? "Pega el registro del cofre o prepara un reparto manual."
                : "Paste a chest log or set up a manual split."}
            </p>
          </div>
        )}
        <div
          className={
            expanded
              ? "grid grid-cols-[1fr_auto] gap-5 2xl:gap-y-7"
              : "flex min-w-0 flex-1 items-center gap-3"
          }
        >
          <label className={field}>
            {expanded && (isEs ? "Actividad" : "Activity")}
            <select
              aria-label={isEs ? "Actividad" : "Activity"}
              value={activity}
              onChange={(e) => setActivity(e.target.value as ActivityProfile)}
              className={`wl-input rounded-lg px-3 ${height}`}
            >
              {ACTIVITIES.map((act) => (
                <option key={act} value={act}>
                  {partyActivityLabel(act, language)}
                </option>
              ))}
            </select>
          </label>
          <div className={field}>
            {expanded && (isEs ? "Hora de inicio (UTC)" : "Start time (UTC)")}
            <div
              className={`flex items-center rounded-lg border border-white/[0.08] bg-[#0D0D10] text-zinc-300 ${height}`}
            >
              <button
                type="button"
                className="h-full px-2 hover:text-white"
                aria-label="-1h UTC"
                onClick={() =>
                  applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, -1))
                }
              >
                <ChevronLeft size={14} />
              </button>
              <input
                aria-label={isEs ? "Hora UTC" : "UTC time"}
                type="time"
                value={sessionUtcHHMM}
                onChange={(e) => applySessionUtcHour(e.target.value)}
                className="w-[100px] px-1 text-[13px] font-semibold"
              />
              {!expanded && (
                <span className="text-[11px] text-zinc-400">UTC</span>
              )}
              <button
                type="button"
                className="h-full px-2 hover:text-white"
                aria-label="+1h UTC"
                onClick={() =>
                  applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, 1))
                }
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
          <label className={field + " col-span-full flex-1"}>
            {expanded && (isEs ? "Nota opcional" : "Optional note")}
            <input
              value={sessionNote}
              onChange={(e) => setSessionNote(e.target.value)}
              placeholder={
                expanded
                  ? isEs
                    ? "Ej. Salida de Lymhurst"
                    : "e.g. Lymhurst run"
                  : isEs
                    ? "Nota opcional"
                    : "Optional note"
              }
              aria-label={isEs ? "Nota opcional" : "Optional note"}
              className={`wl-input w-full rounded-lg px-3 ${height}`}
            />
          </label>
        </div>
        <div className="flex items-center gap-3 text-[13px]">
          <div
            className={`flex items-stretch rounded-lg border border-white/[0.08] bg-white/[0.05] ${height} ${expanded ? "flex-1" : ""}`}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleQuickPasteChest()}
              className="flex flex-1 items-center justify-center gap-2 rounded-l-lg px-3 font-semibold whitespace-nowrap hover:bg-white/[0.05] disabled:opacity-50"
            >
              <ClipboardPaste size={15} />
              {pasteLabel}
              <kbd className="rounded border border-white/10 bg-[#111114] px-1.5 py-0.5 font-sans text-[11px] font-medium text-zinc-400">
                Ctrl+V
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setChestModalOpen(true)}
              title={
                isEs
                  ? "Editar cofre y periodo UTC"
                  : "Edit chest and UTC window"
              }
              className="rounded-r-lg border-l border-white/[0.08] px-2.5 text-zinc-400 hover:text-white"
            >
              <Clock size={15} />
            </button>
          </div>
          {(expanded || chestPreview) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => openSplit(false)}
              className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 whitespace-nowrap ${height} ${expanded ? "wl-gold-action flex-1" : "wl-btn-secondary"}`}
            >
              <Coins size={16} />
              {expanded
                ? isEs
                  ? "Abrir Repartir Loot"
                  : "Open Split Loot"
                : isEs
                  ? "Repartir cofre"
                  : "Split chest"}
            </button>
          )}
        </div>
      </section>
    );
  }

  function renderChestAudit() {
    return (
      <div className="relative flex flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-[15px] font-semibold text-zinc-100">
              {isEs ? "Revisión del cofre" : "Chest audit"}
            </h3>
            <span className="font-display text-sm text-[#D4B475]">
              {formatSilver(activeChestSilver, language)}{" "}
              {isEs ? "plata" : "silver"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {playerRows.length > 0 && (
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#09090B] p-0.5">
                {(
                  [
                    ["all", `${t.statusAll} (${playerRows.length})`],
                    [
                      "missing",
                      `${t.missingLabel} (${missingPlayersAlert.length})`,
                    ],
                    [
                      "clear",
                      `${t.allClearLabel} (${playerRows.filter((row) => !row.hasIssue).length})`,
                    ],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRowFilter(key)}
                    className={`tabular-nums rounded-md px-2.5 py-1 text-[12px] font-semibold ${
                      rowFilter === key
                        ? key === "missing" && missingPlayersAlert.length > 0
                          ? "bg-[#D9535F] text-white"
                          : "bg-zinc-50 text-[#08080A]"
                        : "text-zinc-300 hover:text-zinc-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              disabled={playerRows.length === 0}
              onClick={() => void handleCopyPartySummary()}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                copiedSummary
                  ? "border-[#52B788]/35 bg-[#52B788]/12 text-[#52B788]"
                  : "border-white/[0.08] bg-white/[0.05] text-zinc-200 hover:border-white/[0.16] hover:bg-white/[0.1] hover:text-white"
              }`}
            >
              {copiedSummary ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>{isEs ? "Copiado" : "Copied"}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Copiar resumen" : "Copy summary"}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Suspicious Withdrawals Alert inside roster card */}
        {auditReport && auditReport.suspicious_withdrawals.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#D9535F]/28 bg-[#D9535F]/10 px-5 py-2.5 text-[12.5px] text-zinc-200">
            <div className="flex items-center gap-2 font-semibold text-[#D9535F]">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{t.suspiciousWithdrawalsTitle}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {auditReport.suspicious_withdrawals.map((w, idx) => (
                <span
                  key={`${w.player_name}-${w.item_name}-${idx}`}
                  className="tabular-nums rounded-md border border-[#D9535F]/30 bg-[#09090B]/85 px-2 py-0.5 text-[12px] text-zinc-100"
                >
                  <strong className="text-[#D9535F]">{w.player_name}</strong> ·{" "}
                  {formatLootName(w.item_name, w.enchantment)} (-
                  {w.net_withdrawn})
                </span>
              ))}
            </div>
          </div>
        )}

        {playerRows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-white/[0.09] bg-white/[0.025] text-[12px] font-medium text-zinc-300">
                  <th className="py-2.5 pr-3 pl-5">{t.colPlayer}</th>
                  <th className="px-3 py-2.5">
                    {isEs ? "Botín" : t.colLooted}
                  </th>
                  <th className="px-3 py-2.5">{t.colDeposited}</th>
                  <th className="py-2.5 pr-5 pl-3">{t.colMissing}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.07]">
                {visibleRows.map((row) => {
                  return (
                    <tr
                      key={row.playerName}
                      className={`align-top ${
                        row.hasIssue
                          ? "bg-[#D9535F]/[0.06] hover:bg-[#D9535F]/[0.1]"
                          : "hover:bg-white/[0.025]"
                      }`}
                    >
                      <td className="py-3 pr-3 pl-5 font-semibold">
                        {row.playerName}
                      </td>
                      <td className="px-3 py-3">
                        {row.lootedItems.length === 0 ? (
                          <span className="text-[12.5px] text-zinc-400">—</span>
                        ) : (
                          <div className="flex max-w-[380px] flex-wrap gap-1.5">
                            {row.lootedItems.map((item) => (
                              <div
                                key={`loot-${item.item_key}-${item.player_name}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#16161A] py-0.5 pr-2 pl-1 text-[12px]"
                              >
                                <AlbionItemIcon
                                  itemId={resolveIconForItem(item)}
                                  size={22}
                                  alt={item.item_name}
                                />
                                <span className="max-w-[140px] truncate font-medium text-zinc-50">
                                  {item.item_name}
                                </span>
                                <span className="tabular-nums text-[11.5px] font-semibold text-zinc-300">
                                  ×{item.quantity_looted}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3">
                        {row.depositedItems.length === 0 ? (
                          <span className="text-[12.5px] text-zinc-400">—</span>
                        ) : (
                          <div className="flex max-w-[380px] flex-wrap gap-1.5">
                            {row.depositedItems.map((item) => (
                              <div
                                key={`dep-${item.item_key}-${item.player_name}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#16161A] py-0.5 pr-2 pl-1 text-[12px]"
                              >
                                <AlbionItemIcon
                                  itemId={resolveIconForItem(item)}
                                  size={22}
                                  alt={item.item_name}
                                />
                                <span className="max-w-[140px] truncate font-medium text-zinc-100">
                                  {item.item_name}
                                </span>
                                <span className="tabular-nums text-[11.5px] font-semibold text-zinc-300">
                                  ×{item.quantity_deposited}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="py-3 pr-5 pl-3">
                        {!row.hasIssue ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.09] bg-white/[0.04] px-2 py-1 text-[12px] font-medium text-zinc-300">
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#52B788]" />
                            <span>{t.allClearLabel}</span>
                          </span>
                        ) : (
                          <div className="space-y-1.5">
                            {row.missingItems.map((item) => (
                              <div
                                key={`miss-${item.item_key}-${item.player_name}`}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[#D9535F]/35 bg-[#D9535F]/10 py-1 pr-2 pl-1.5"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <AlbionItemIcon
                                    itemId={resolveIconForItem(item)}
                                    size={24}
                                    alt={item.item_name}
                                  />
                                  <div className="min-w-0">
                                    <div className="truncate text-[12.5px] font-semibold text-zinc-50">
                                      {formatLootName(
                                        item.item_name,
                                        item.enchantment,
                                      )}
                                    </div>
                                    <div className="tabular-nums text-[11.5px] font-semibold text-[#D9535F]">
                                      {isEs ? "Falta" : "Missing"} ×
                                      {item.quantity_missing}
                                      {item.estimated_missing_value > 0
                                        ? ` · ${formatCompactSilver(item.estimated_missing_value, language)}`
                                        : ""}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleResolveItem(item)}
                                    title={
                                      isEs
                                        ? "Marcar como devuelto"
                                        : "Mark as returned"
                                    }
                                    className="rounded-md border border-[#52B788]/30 bg-[#52B788]/12 p-1 text-[#52B788] hover:bg-[#52B788]/22"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleMarkLostOnDeath(item)
                                    }
                                    title={
                                      isEs
                                        ? "Perdido al morir"
                                        : "Lost on death"
                                    }
                                    className="rounded-md border border-white/[0.14] bg-black/35 p-1 text-zinc-300 hover:text-zinc-50"
                                  >
                                    <Skull className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            ))}

                            {row.withdrawals.map((w, idx) => (
                              <div
                                key={`wd-${w.item_name}-${idx}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#D9535F]/35 bg-[#D9535F]/10 px-2.5 py-1 text-[12px] font-semibold text-[#D9535F]"
                              >
                                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[#D9535F]" />
                                <span className="tabular-nums">
                                  {isEs ? "Retiró" : "Withdrew"} ×
                                  {w.net_withdrawn}{" "}
                                  {formatLootName(w.item_name, w.enchantment)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  function renderPartyHistoryCard() {
    return (
      <div className="relative flex flex-1 flex-col">
        <div className="space-y-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-zinc-400" />
              <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
                {isEs ? "Historial de Pagos" : "Payout History"}
              </h3>
            </div>
            <span className="tabular-nums text-[12px] font-medium text-zinc-400">
              {filteredPings.length}{" "}
              {filteredPings.length === 1
                ? isEs
                  ? "pago"
                  : "payout"
                : isEs
                  ? "pagos"
                  : "payouts"}{" "}
              ·{" "}
              <span className="font-semibold text-[#D4B475]">
                {formatCompactSilver(totalFilteredPingSilver, language)}{" "}
                {isEs ? "plata" : "silver"}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setPingFilter("all")}
              className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold ${
                pingFilter === "all"
                  ? "bg-zinc-50 text-[#08080A]"
                  : "border border-white/[0.09] bg-white/[0.04] text-zinc-300 hover:text-zinc-50"
              }`}
            >
              {isEs ? "Todos" : "All"}
            </button>
            {ACTIVITIES.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => setPingFilter(act)}
                className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold ${
                  pingFilter === act
                    ? "bg-zinc-50 text-[#08080A]"
                    : "border border-white/[0.09] bg-white/[0.04] text-zinc-300 hover:text-zinc-50"
                }`}
              >
                {partyActivityLabel(act, language)}
              </button>
            ))}
          </div>
        </div>

        {filteredPings.length === 0 ? (
          <InlineEmptyState
            message={
              pingHistory.length === 0
                ? isEs
                  ? "Sin repartos guardados todavía."
                  : "No saved splits yet."
                : isEs
                  ? "Sin pagos para este tipo de contenido."
                  : "No payouts for this activity type."
            }
          />
        ) : (
          <div className="max-h-[620px] divide-y divide-white/[0.07] overflow-y-auto">
            {filteredPings.map((ping) => {
              const pingOverCap =
                ping.party_cap !== null &&
                ping.participants_count > ping.party_cap;
              const extraParts: string[] = [];
              if (ping.caller_silver > 0) {
                extraParts.push(
                  `Caller ${ping.caller_pct ? ping.caller_pct + "%" : ""} (${formatCompactSilver(ping.caller_silver, language)})`,
                );
              }
              if (ping.scout_count > 0 && ping.scouts_total_silver > 0) {
                extraParts.push(
                  `${ping.scout_count} ${ping.scout_count === 1 ? "scout" : "scouts"} (${formatCompactSilver(ping.scouts_total_silver, language)} total)`,
                );
              }

              return (
                <div
                  key={ping.id}
                  className="space-y-2.5 px-5 py-3.5 hover:bg-white/[0.025]"
                >
                  {/* Row 1: Activity + Title + Actions */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="shrink-0 rounded border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 text-[11px] font-semibold text-zinc-200">
                          {partyActivityLabel(ping.activity_type, language)}
                        </span>
                        <span className="truncate text-[13.5px] font-semibold text-zinc-50">
                          {ping.title}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-zinc-400">
                        <span className="tabular-nums text-zinc-400">
                          {ping.utc_stamp}
                        </span>
                        {extraParts.length > 0 ? (
                          <span className="tabular-nums">
                            · {extraParts.join(" · ")}
                          </span>
                        ) : (
                          <span>
                            · {isEs ? "Reparto directo" : "Direct split"}
                          </span>
                        )}
                        {ping.bank_repair_silver > 0 && (
                          <span className="tabular-nums text-zinc-400">
                            · −
                            {formatCompactSilver(
                              ping.bank_repair_silver,
                              language,
                            )}{" "}
                            {isEs ? "reparación" : "repair"}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setViewingPing(ping)}
                        title={isEs ? "Ver comprobante" : "View receipt"}
                        aria-label={isEs ? "Ver comprobante" : "View receipt"}
                        className="rounded-lg border border-white/[0.09] bg-white/[0.05] p-1.5 text-zinc-300 hover:border-white/[0.18] hover:bg-white/[0.1] hover:text-white"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyPingText(ping)}
                        title={t.copyTextBtn}
                        aria-label={t.copyTextBtn}
                        className={`rounded-lg border p-1.5 ${
                          copiedPingId === ping.id
                            ? "border-[#52B788]/35 bg-[#52B788]/12 text-[#52B788]"
                            : "border-white/[0.1] bg-[#16161A] text-zinc-200 hover:border-white/[0.2] hover:text-zinc-50"
                        }`}
                      >
                        {copiedPingId === ping.id ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeletePing(ping.id)}
                        title={isEs ? "Eliminar" : "Delete"}
                        aria-label={isEs ? "Eliminar" : "Delete"}
                        className="rounded-lg border border-white/[0.1] bg-[#16161A] p-1.5 text-zinc-300 hover:border-[#D9535F]/40 hover:bg-[#D9535F]/12 hover:text-[#D9535F]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Hairline-aligned payout metrics */}
                  <div className="grid grid-cols-3 divide-x divide-white/[0.07] border-t border-white/[0.06] pt-2.5">
                    <div className="pr-3">
                      <div className="text-[11px] font-medium text-zinc-400">
                        {isEs ? "Grupo" : "Party"}
                      </div>
                      <div
                        className={`tabular-nums mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold ${
                          pingOverCap ? "text-[#D9535F]" : "text-zinc-100"
                        }`}
                      >
                        <Users className="h-3.5 w-3.5 text-zinc-400" />
                        <span>
                          {ping.party_cap !== null
                            ? `${ping.participants_count}/${ping.party_cap}`
                            : ping.participants_count}
                        </span>
                      </div>
                    </div>

                    <div className="px-3">
                      <div className="text-[11px] font-medium text-zinc-400">
                        {isEs ? "Cofre neto" : "Net chest"}
                      </div>
                      <div className="tabular-nums mt-0.5 text-[13px] font-semibold text-zinc-100">
                        {formatCompactSilver(
                          ping.distributable_silver,
                          language,
                        )}
                      </div>
                    </div>

                    <div className="pl-3 text-right">
                      <div className="text-[11px] font-medium text-zinc-400">
                        {isEs ? "Pago base" : "Base pay"}
                      </div>
                      <div
                        title={formatSilver(ping.per_person_silver, language)}
                        className="font-display tabular-nums mt-0.5 text-[14.5px] font-semibold text-[#D4B475]"
                      >
                        {formatSilver(ping.per_person_silver, language)}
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

  return (
    <div className="combat-loot tabular-nums flex h-[calc(100vh-106px)] min-h-[460px] flex-col">
      <div className="shrink-0">
        <SubTabBar<CombatLootSubTab>
          activeTab={subTab}
          onChange={(tab) => {
            setSubTab(tab);
            setDetail(null);
          }}
          tabs={[
            {
              id: "solo",
              label: t.combatTabSolo,
              icon: User,
            },
            {
              id: "party",
              label: t.combatTabParty,
              icon: Users,
              badge: partyCount || undefined,
            },
          ]}
          right={renderLiveStatusCluster(subTab === "solo")}
        />
      </div>

      {subTab === "solo" ? (
        <CombatLootSession
          session={session}
          elapsedMs={effectiveElapsedMs}
          language={language}
        />
      ) : detail === "history" ? (
        <div className="mt-4 min-h-0 overflow-y-auto">
          <Panel>{renderPartyHistoryCard()}</Panel>
        </div>
      ) : detail === "audit" && auditReport ? (
        <>
          {renderChestControls(false)}
          {filterSummary && (
            <button
              type="button"
              className="self-start py-3 text-xs text-zinc-400 hover:text-white"
              onClick={() => setChestModalOpen(true)}
            >
              {isEs ? "Periodo UTC" : "UTC window"} ·{" "}
              {activeTimeFilter.period === "all"
                ? isEs
                  ? "Todo"
                  : "All"
                : timePreset === "manual"
                  ? manualSinceUtc
                  : auditPeriods.find(([key]) => key === timePreset)?.[
                      isEs ? 1 : 2
                    ]}
              {filterSummary.discarded_entries > 0 &&
                ` · ${filterSummary.discarded_entries} ${isEs ? "anteriores ignorados" : "older ignored"}`}
            </button>
          )}
          <div className="min-h-0 overflow-y-auto">
            <Panel>{renderChestAudit()}</Panel>
          </div>
        </>
      ) : inParty ? (
        <>
          <PartyWorkspace
            language={language}
            rows={partyRows}
            silver={partySilver}
            zone={activeZone}
            feed={liveCombatLoot.party_loot_feed ?? []}
            onSplit={() => openSplit(true)}
          />
          {renderChestControls(false)}
        </>
      ) : (
        renderStandby()
      )}

      {/* Paste Chest Modal */}
      {chestModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div className="wl-modal-surface wl-animate-card w-full max-w-[600px] overflow-hidden rounded-xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <ClipboardPaste className="h-4 w-4 text-zinc-400" />
                <span className="text-[14.5px] font-semibold text-zinc-100">
                  {isEs ? "Pegar cofre" : "Paste chest"} (Ctrl+V)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setChestModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-2.5">
                <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                  <Clock className="h-3.5 w-3.5 text-zinc-400" />
                  {isEs ? "Ventana UTC" : "UTC window"}
                </span>
                {auditPeriods
                  .filter(([key]) => key !== "session" || firstPickup !== null)
                  .map(([key, esLabel, enLabel]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTimePreset(key)}
                      className={`rounded-md px-2.5 py-1 text-[12px] font-medium ${
                        activeTimeFilter.period === key
                          ? "bg-zinc-50 font-semibold text-[#08080A]"
                          : "text-zinc-300 hover:bg-white/[0.07] hover:text-zinc-50"
                      }`}
                    >
                      {isEs ? esLabel : enLabel}
                    </button>
                  ))}
                {timePreset === "manual" && (
                  <input
                    type="time"
                    value={manualSinceUtc}
                    onChange={(e) => {
                      setManualSinceUtc(e.target.value);
                      if (/^\d{2}:\d{2}$/.test(e.target.value.trim())) {
                        setSessionUtcHHMM(e.target.value.trim());
                      }
                    }}
                    placeholder="18:00"
                    className="wl-input tabular-nums ml-1 w-32 rounded-lg px-2.5 py-1 text-[12px]"
                  />
                )}
              </div>

              <textarea
                value={rawChestLog}
                onChange={(e) => setRawChestLog(e.target.value)}
                autoFocus
                rows={8}
                placeholder={t.chestLogPlaceholder}
                className="wl-input code-mono w-full resize-y rounded-lg p-3.5 text-[12.5px] leading-relaxed"
              />

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setChestModalOpen(false)}
                  className="wl-btn-secondary rounded-lg px-4 py-2 text-[13px]"
                >
                  {isEs ? "Cancelar" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleApplyChestModal()}
                  className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
                >
                  {isEs ? "Aplicar cofre" : "Apply chest"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Saved Ping Comprobante Preview Modal */}
      {viewingPing && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setViewingPing(null)}
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="wl-modal-surface wl-animate-card relative flex max-h-[92vh] w-full max-w-[780px] flex-col overflow-hidden rounded-xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Coins className="h-4 w-4 text-zinc-400" />
                <span className="text-[14px] font-semibold text-zinc-100">
                  {isEs ? "Comprobante de reparto" : "Loot split receipt"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewingPing(null)}
                aria-label={isEs ? "Cerrar" : "Close"}
                className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <SplitSummaryCard
                data={pingRecordToCardData(viewingPing)}
                language={language}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-3.5">
                <ReceiptExportActions
                  data={pingRecordToCardData(viewingPing)}
                  language={language}
                  onNotify={onNotify}
                />
                <button
                  type="button"
                  onClick={() => setViewingPing(null)}
                  className="wl-btn-secondary rounded-lg px-3.5 py-2 text-[12.5px]"
                >
                  {isEs ? "Cerrar" : "Close"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Live split studio */}
      {split && (
        <LootSplitStudio
          language={language}
          server={server ?? playerSnapshot?.server ?? activeProfile?.server}
          contentTitle={contentTitle}
          activity={activity}
          initialChestSilver={split.silver}
          locked={split.locked}
          chest={split.chest}
          guildName={
            playerSnapshot?.guild_name ||
            (activeProfile &&
            (activeProfile.guild_id || activeProfile.id !== "default-guild")
              ? activeProfile.name
              : undefined)
          }
          initialParticipantNames={split.names}
          missingPlayers={split.missing}
          onClose={() => setSplit(null)}
          onSplitSaved={handleSplitSaved}
        />
      )}
    </div>
  );
}
