import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Coins,
  Copy,
  Eye,
  History,
  MapPin,
  RotateCcw,
  ShieldAlert,
  Skull,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { CombatLootSession } from "../components/CombatLootSession";
import {
  LootSplitWizard,
  pingRecordToCardData,
  ReceiptExportActions,
  SplitSummaryCard,
  type MissingPlayerAlert,
} from "../components/LootSplitWizard";
import { InlineEmptyState, Panel, SubTabBar } from "../components/ui";
import {
  activityLabel,
  defaultPartySizeForActivity,
  formatCompactSilver,
  formatSilver,
  TEXT,
} from "../lib/i18n";
import { formatReceiptDiscordText } from "../lib/splitReceipt";
import {
  createIdleLiveSession,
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
  CallerLootBatch,
  ChestParseResult,
  ChestTimeFilter,
  CombatLootLiveUpdate,
  DeathLossEntry,
  ExternalLootEvent,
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

type TimePreset = "2h" | "4h" | "8h" | "manual" | "all";
type RowFilter = "all" | "missing" | "clear";

const ACTIVITIES: ActivityProfile[] = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
];

const QUICK_UTC_HOURS = [
  "00:00",
  "03:00",
  "12:00",
  "15:00",
  "18:00",
  "20:00",
  "21:00",
  "22:00",
] as const;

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
  const base = `${activityLabel(act, lang)} · ${utcHHMM} UTC`;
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

  async function handleResetSoloSession() {
    try {
      const snap = await api.resetLiveSession();
      setSession(normalizeLiveSession(snap.session));
      setListenerStatus(snap.listener_status);
      setLiveCombatLoot(snap.combat_loot);
    } catch {
      setSession(createIdleLiveSession());
    }
    onNotify(isEs ? "Sesión reiniciada." : "Session reset.");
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
  const [timePreset, setTimePreset] = useState<TimePreset>("manual");
  const [manualSinceUtc, setManualSinceUtc] = useState(initialUtcHHMM);
  const [utcPickerOpen, setUtcPickerOpen] = useState(false);
  const [customUtcDraft, setCustomUtcDraft] = useState(initialUtcHHMM);
  const utcPickerRef = useRef<HTMLDivElement>(null);

  const [rawChestLog, setRawChestLog] = useState("");
  const [chestPreview, setChestPreview] = useState<ChestParseResult | null>(
    null,
  );
  const [deathLosses, setDeathLosses] = useState<DeathLossEntry[]>([]);
  const [resolutions, setResolutions] = useState<ManualResolution[]>([]);
  const [liveCombatLoot, setLiveCombatLoot] =
    useState<CombatLootLiveUpdate | null>(null);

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
    missing: MissingPlayerAlert[];
  } | null>(null);
  const wizardOpen = split !== null;
  const [busy, setBusy] = useState(false);
  const [enablingCapture, setEnablingCapture] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const [pingHistory, setPingHistory] = useState<PingSplitRecord[]>([]);
  const [pingFilter, setPingFilter] = useState<"all" | ActivityProfile>("all");
  const [viewingPing, setViewingPing] = useState<PingSplitRecord | null>(null);
  const [copiedPingId, setCopiedPingId] = useState<string | null>(null);

  const contentTitle = useMemo(
    () =>
      buildDefaultSessionTitle(activity, language, sessionUtcHHMM, sessionNote),
    [activity, language, sessionUtcHHMM, sessionNote],
  );

  useEffect(() => {
    if (!utcPickerOpen) return;
    function handleOutside(e: MouseEvent) {
      if (!utcPickerRef.current?.contains(e.target as Node)) {
        setUtcPickerOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [utcPickerOpen]);

  function applySessionUtcHour(nextHHMM: string) {
    const clean = nextHHMM.trim();
    if (!/^\d{2}:\d{2}$/.test(clean)) return;
    setSessionUtcHHMM(clean);
    setCustomUtcDraft(clean);
    setTimePreset("manual");
    setManualSinceUtc(clean);
  }

  function handleActivityChange(nextAct: ActivityProfile) {
    setActivity(nextAct);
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

    api
      .getCombatLootLiveState()
      .then((snap) => {
        if (active) setLiveCombatLoot(snap);
      })
      .catch(() => {
        /* ignore outside Tauri */
      });

    let unlistenLive = () => {};
    void subscribeCombatLootUpdates((next) => {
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
  }, []);

  // Photon membership is authoritative. A pasted chest may contain former
  // members or other guild players and must never change this roster.
  const partyRows = useMemo(() => {
    if (!liveCombatLoot?.in_party || liveCombatLoot.party_member_count < 2)
      return [];
    return liveCombatLoot.party_members.map((member) => ({
      member,
      quantity: member.looted_items.reduce(
        (sum, item) => sum + item.quantity,
        0,
      ),
      silver: member.looted_items.reduce(
        (sum, item) => sum + item.quantity * item.estimated_unit_value,
        0,
      ),
    }));
  }, [liveCombatLoot]);
  const partyCount = partyRows.length;
  const partySilver = partyRows.reduce((sum, row) => sum + row.silver, 0);

  const liveLootEvents = useMemo<ExternalLootEvent[]>(() => {
    if (!partyRows.length) return [];
    const sourceLabel = isEs ? "En vivo" : "Live";
    const events: ExternalLootEvent[] = [];
    for (const { member } of partyRows) {
      for (const item of member.looted_items) {
        events.push({
          timestamp: item.timestamp_utc,
          epoch_secs: null,
          player: member.player_name,
          player_guild: null,
          player_alliance: null,
          item_id: item.item_id,
          item_name: isEs ? item.name_es : item.name_en,
          enchantment: item.enchantment,
          quantity: item.quantity,
          looted_from: null,
          estimated_value: item.estimated_unit_value,
          caller_source: sourceLabel,
        });
      }
    }
    return events;
  }, [partyRows, isEs]);

  const liveLootSignature = useMemo(
    () =>
      liveLootEvents
        .map(
          (e) =>
            `${e.player}:${e.item_id ?? e.item_name}:${e.quantity}:${e.estimated_value}`,
        )
        .join("\n"),
    [liveLootEvents],
  );

  const activeTimeFilter = useMemo<ChestTimeFilter>(() => {
    switch (timePreset) {
      case "2h":
        return { mode: "last_hours", hours: 2 };
      case "4h":
        return { mode: "last_hours", hours: 4 };
      case "8h":
        return { mode: "last_hours", hours: 8 };
      case "manual":
        return { mode: "since_utc", time: manualSinceUtc.trim() };
      case "all":
        return { mode: "all" };
    }
  }, [timePreset, manualSinceUtc]);

  const recomputeContent = useCallback(
    async (params: {
      chestRaw: string;
      deaths: DeathLossEntry[];
      manualRes: ManualResolution[];
      filter: ChestTimeFilter;
      liveEvents?: ExternalLootEvent[];
    }) => {
      const hasChest = params.chestRaw.trim().length > 0;
      const liveEvs = params.liveEvents ?? liveLootEvents;
      if (!hasChest) {
        setChestPreview(null);
        setAuditReport(null);
        return;
      }

      setBusy(true);
      try {
        const chestRes = await api.parseChestLog(
          params.chestRaw,
          params.filter,
        );
        setChestPreview(chestRes);

        const parsedBatches: CallerLootBatch[] = [];
        if (liveEvs.length > 0) {
          parsedBatches.push({
            caller_name: isEs ? "En vivo" : "Live",
            events: liveEvs,
          });
        }

        const report = await api.runAudit({
          caller_batches: parsedBatches,
          chest_entries: chestRes.entries,
          death_losses: params.deaths,
          resolutions: params.manualRes,
          guild_members: activeProfile?.members ?? [],
          price_overrides: {},
          dedupe_window_secs: 5,
        });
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
    [activeProfile?.members, onAuditReady, onNotify, liveLootEvents, isEs],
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
        liveEvents: liveLootEvents,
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
      if (chestModalOpen || wizardOpen || viewingPing) return;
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
    wizardOpen,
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
    setCustomUtcDraft(freshHHMM);
    setTimePreset("manual");
    setManualSinceUtc(freshHHMM);
    setSessionNote("");
    setRawChestLog("");
    setChestPreview(null);
    setDeathLosses([]);
    setResolutions([]);
    setAuditReport(null);
    setRowFilter("all");
    void api
      .resetLiveSession()
      .then((snap) => {
        setSession(normalizeLiveSession(snap.session));
        setListenerStatus(snap.listener_status);
        setLiveCombatLoot(snap.combat_loot);
      })
      .catch(() => {
        setLiveCombatLoot(null);
      });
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

  const missingPlayersAlert = useMemo<MissingPlayerAlert[]>(() => {
    return playerRows
      .filter((r) => r.hasIssue)
      .map((r) => ({
        playerName: r.playerName,
        missingCount:
          r.totalMissing +
          r.withdrawals.reduce((sum, w) => sum + w.net_withdrawn, 0),
        missingSilver: r.missingSilver,
      }));
  }, [playerRows]);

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

  function openSplitWizard(fromParty: boolean) {
    // Freeze the handoff so later pickups or departures cannot edit an open split.
    const names = fromParty
      ? partyRows.map(({ member }) => member.player_name)
      : playerRows.map((row) => row.playerName);
    setSplit({
      names,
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

  // ── SOLO TAB RENDERERS ────────────────────────────────────────────────────

  function renderLiveStatusCluster(showSoloReset: boolean) {
    const activeZone = liveCombatLoot?.zone_name ?? session.zoneName;
    return (
      <div className="flex flex-wrap items-center gap-2">
        {!showSoloReset && activeZone && (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
            <MapPin className="h-3.5 w-3.5 text-zinc-500" />
            <span className="max-w-[220px] truncate">{activeZone}</span>
          </span>
        )}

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
                : "border-white/[0.08] bg-[#111113] text-zinc-400"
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

        {showSoloReset && sessionHasData && (
          <button
            type="button"
            onClick={() => void handleResetSoloSession()}
            className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]"
          >
            <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
            <span>{t.homeResetSession}</span>
          </button>
        )}
      </div>
    );
  }

  function renderLiveParty() {
    if (!partyCount) {
      return (
        <section className="flex min-h-64 flex-col items-center justify-center gap-2 border-b border-white/[0.08] px-5 text-center">
          <Users size={26} strokeWidth={1.5} className="mb-1 text-zinc-500" />
          <h2 className="text-[17px] font-semibold tracking-tight">
            {isEs ? "Sin grupo" : "No party"}
          </h2>
          <p className="text-[13px] text-zinc-400">
            {isEs
              ? "Cuando te unas a un grupo en Albion, Pandora registrará automáticamente el daño, la curación y el botín de cada miembro."
              : "Join a party in Albion to automatically track each member’s damage, healing and loot."}
          </p>
          {(isListenerDisabled || needsPermission) && (
            <button
              type="button"
              disabled={enablingCapture}
              onClick={() => void handleEnableLiveDetection()}
              className="wl-btn-primary mt-3 rounded-md px-4 py-2 text-[13px]"
            >
              {isEs ? "Activar detección" : "Enable detection"}
            </button>
          )}
        </section>
      );
    }
    return (
      <section>
        <header className="flex items-center justify-between gap-3 pb-3.5">
          <h2 className="text-[17px] font-semibold tracking-tight">
            {partyCount} {isEs ? "en grupo" : "in party"}
          </h2>
          <button
            type="button"
            onClick={() => void copyLiveSummary()}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-100"
          >
            {copiedSummary ? <Check size={14} /> : <Copy size={14} />}
            {isEs ? "Copiar resumen" : "Copy summary"}
          </button>
          <span className="font-display ml-auto text-base font-semibold text-[#D4B475]">
            {formatSilver(partySilver, language)} {isEs ? "plata" : "silver"}
          </span>
          <button
            type="button"
            onClick={() => openSplitWizard(true)}
            className="wl-btn-primary inline-flex items-center gap-2 rounded-md px-4 py-2 text-[13px]"
          >
            <Coins size={15} />
            {isEs ? "Enviar a Repartir Loot" : "Send to Split Loot"}
          </button>
        </header>
        <table className="w-full border-y border-white/[0.08] text-right text-[13px]">
          <thead className="bg-[#0D0D10] text-xs text-zinc-400">
            <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium">
              <th className="text-left">{t.colPlayer}</th>
              <th>{isEs ? "Daño" : "Damage"}</th>
              <th>{isEs ? "Curación" : "Healing"}</th>
              <th>{isEs ? "Botín" : "Loot"}</th>
              <th>{isEs ? "Valor en plata" : "Silver value"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.08]">
            {partyRows.map(({ member, silver, quantity }) => (
              <tr
                key={member.player_id ?? member.player_name}
                className="hover:bg-[#161619] [&>td]:px-4 [&>td]:py-2.5"
              >
                <td className="text-left">
                  <div className="flex items-center gap-2.5">
                    <AlbionItemIcon
                      itemId={member.weapon_id ?? ""}
                      size={30}
                      fallbackIcon={User}
                      alt=""
                    />
                    <span className="font-semibold">{member.player_name}</span>
                    {member.is_leader && (
                      <span className="text-xs text-zinc-400">
                        {isEs ? "Líder" : "Leader"}
                      </span>
                    )}
                  </div>
                </td>
                <td className="font-display text-sm">
                  {formatSilver(member.damage, language)}
                </td>
                <td className="font-display text-sm">
                  {formatSilver(member.healing, language)}
                </td>
                <td
                  title={member.looted_items
                    .map(
                      (item) =>
                        `${isEs ? item.name_es : item.name_en} ×${item.quantity}`,
                    )
                    .join("\n")}
                >
                  <span className="flex items-center justify-end gap-1">
                    {member.looted_items.slice(-3).map((item) => (
                      <AlbionItemIcon
                        key={`${item.item_id}-${item.quality}`}
                        itemId={item.item_id}
                        quality={item.quality}
                        size={26}
                        alt={isEs ? item.name_es : item.name_en}
                      />
                    ))}
                    <span className="font-display ml-1 text-sm">
                      {formatSilver(quantity, language)}
                    </span>
                  </span>
                </td>
                <td className="font-display text-sm font-medium text-[#D4B475]">
                  {formatSilver(silver, language)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  function renderPartyTopBar() {
    return (
      <section className="relative z-20 space-y-2.5 border-b border-white/[0.08] pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: Activity + UTC Picker + Session Title */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activity}
              onChange={(e) =>
                handleActivityChange(e.target.value as ActivityProfile)
              }
              className="wl-input rounded-lg px-3 py-1.5 text-[13px] font-semibold text-zinc-100"
            >
              {ACTIVITIES.map((act) => (
                <option key={act} value={act}>
                  {activityLabel(act, language)}
                </option>
              ))}
            </select>

            {/* UTC Hour Picker */}
            <div ref={utcPickerRef} className="relative">
              <div className="inline-flex items-center overflow-hidden rounded-lg border border-white/[0.09] bg-[#0D0D10]">
                <button
                  type="button"
                  onClick={() =>
                    applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, -1))
                  }
                  title="-1h UTC"
                  aria-label="-1h UTC"
                  className="px-2 py-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCustomUtcDraft(sessionUtcHHMM);
                    setUtcPickerOpen((o) => !o);
                  }}
                  className="tabular-nums inline-flex items-center gap-1.5 border-x border-white/[0.08] px-2.5 py-1.5 text-[12.5px] font-semibold text-zinc-100 transition-colors hover:bg-white/[0.05]"
                >
                  <Clock className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{sessionUtcHHMM} UTC</span>
                  <ChevronDown className="h-3 w-3 text-zinc-400" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, 1))
                  }
                  title="+1h UTC"
                  aria-label="+1h UTC"
                  className="px-2 py-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {utcPickerOpen && (
                <div className="wl-modal-surface wl-animate-fade absolute top-full left-0 z-40 mt-2 w-72 rounded-xl p-3.5">
                  <div className="flex items-center justify-between gap-2 pb-2.5">
                    <span className="text-[12px] font-semibold text-zinc-200">
                      {isEs ? "Hora de sesión (UTC)" : "Session hour (UTC)"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        applySessionUtcHour(currentUtcHourHHMM());
                        setUtcPickerOpen(false);
                      }}
                      className="rounded-md border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 text-[11.5px] font-medium text-zinc-200 transition-colors hover:bg-white/[0.12] hover:text-white"
                    >
                      {isEs ? "Ahora" : "Now"}
                    </button>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {QUICK_UTC_HOURS.map((hour) => {
                      const active = sessionUtcHHMM === hour;
                      return (
                        <button
                          key={hour}
                          type="button"
                          onClick={() => {
                            applySessionUtcHour(hour);
                            setUtcPickerOpen(false);
                          }}
                          className={`tabular-nums rounded-md py-1.5 text-[12px] font-semibold transition-colors ${
                            active
                              ? "bg-zinc-50 text-[#08080A]"
                              : "border border-white/[0.1] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09] hover:text-zinc-50"
                          }`}
                        >
                          {hour}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-3 flex items-center gap-2 border-t border-white/[0.08] pt-3">
                    <input
                      value={customUtcDraft}
                      onChange={(e) => setCustomUtcDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          applySessionUtcHour(customUtcDraft);
                          setUtcPickerOpen(false);
                        }
                      }}
                      placeholder="18:00"
                      maxLength={5}
                      className="wl-input tabular-nums w-24 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold"
                    />
                    <span className="text-[12px] font-medium text-zinc-300">
                      UTC
                    </span>
                    <button
                      type="button"
                      disabled={!/^\d{2}:\d{2}$/.test(customUtcDraft.trim())}
                      onClick={() => {
                        applySessionUtcHour(customUtcDraft);
                        setUtcPickerOpen(false);
                      }}
                      className="wl-btn-primary ml-auto rounded-lg px-3 py-1.5 text-[12px]"
                    >
                      {isEs ? "Aplicar" : "Apply"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <input
              value={sessionNote}
              onChange={(e) => setSessionNote(e.target.value)}
              placeholder={
                isEs
                  ? "Nota opcional (ej. CTA Lymhurst)"
                  : "Optional note (e.g. Lymhurst CTA)"
              }
              aria-label={isEs ? "Nota opcional" : "Optional note"}
              className="wl-input w-56 rounded-lg px-3 py-1.5 text-[13px] text-zinc-100 sm:w-64"
            />
          </div>

          {/* Right: Paste Chest (secondary) + Repartir Loot (primary CTA) */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-white/[0.1] bg-white/[0.05] text-zinc-200 transition-colors hover:border-white/[0.18]">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleQuickPasteChest()}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium text-zinc-200 transition-colors hover:bg-white/[0.06] hover:text-white active:scale-[0.98] disabled:opacity-50"
              >
                <ClipboardPaste className="h-3.5 w-3.5 text-zinc-400" />
                <span>{t.pasteChestBtn}</span>
                <kbd className="hidden rounded border border-white/[0.1] bg-[#09090B] px-1.5 py-0.5 text-[10.5px] font-semibold text-zinc-400 sm:inline-block">
                  Ctrl+V
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => setChestModalOpen(true)}
                title={
                  isEs
                    ? "Abrir editor y rango UTC del cofre"
                    : "Open chest paste & UTC window"
                }
                className="border-l border-white/[0.08] px-2.5 py-2 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
              >
                <Clock className="h-3.5 w-3.5" />
              </button>
            </div>

            {(!partyCount || chestPreview) && (
              <button
                type="button"
                onClick={() => openSplitWizard(false)}
                className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
              >
                <Coins size={15} />
                {partyCount
                  ? isEs
                    ? "Repartir cofre"
                    : "Split chest"
                  : t.splitLootBtn}
              </button>
            )}

            {(playerRows.length > 0 || partyCount > 0) && (
              <button
                type="button"
                onClick={handleClearContent}
                title={isEs ? "Limpiar sesión" : "Clear session"}
                className="wl-btn-secondary rounded-lg p-2 text-zinc-300 hover:text-zinc-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Optional subtle UTC Filter Line */}
        {filterSummary && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-zinc-400">
            <div className="inline-flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 text-zinc-500" />
              <span className="tabular-nums">
                {isEs ? "Ventana UTC:" : "UTC window:"}{" "}
                <strong className="font-medium text-zinc-200">
                  {timePreset === "all"
                    ? isEs
                      ? "Todo"
                      : "All"
                    : timePreset === "manual"
                      ? `${isEs ? "Desde" : "Since"} ${manualSinceUtc} UTC`
                      : isEs
                        ? `Últimas ${timePreset}`
                        : `Last ${timePreset}`}
                </strong>
              </span>
              {filterSummary.discarded_entries > 0 && (
                <span className="tabular-nums text-zinc-500">
                  · {filterSummary.discarded_entries}{" "}
                  {isEs ? "anteriores ignorados" : "older ignored"}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setChestModalOpen(true)}
              className="text-[12px] font-medium text-zinc-300 underline decoration-white/25 underline-offset-4 transition-colors hover:text-zinc-50"
            >
              {isEs ? "Cambiar ventana" : "Change window"}
            </button>
          </div>
        )}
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
                      `${t.allClearLabel} (${playerRows.length - missingPlayersAlert.length})`,
                    ],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRowFilter(key)}
                    className={`tabular-nums rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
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
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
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
                      className={`align-top transition-colors ${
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
                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#161619] py-0.5 pr-2 pl-1 text-[12px]"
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
                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#161619] py-0.5 pr-2 pl-1 text-[12px]"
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
                                    className="rounded-md border border-[#52B788]/30 bg-[#52B788]/12 p-1 text-[#52B788] transition-colors hover:bg-[#52B788]/22"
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
                                    className="rounded-md border border-white/[0.14] bg-black/35 p-1 text-zinc-300 transition-colors hover:text-zinc-50"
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
              className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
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
                className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                  pingFilter === act
                    ? "bg-zinc-50 text-[#08080A]"
                    : "border border-white/[0.09] bg-white/[0.04] text-zinc-300 hover:text-zinc-50"
                }`}
              >
                {activityLabel(act, language)}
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
                  `Caller ${ping.caller_pct}% (${formatCompactSilver(ping.caller_silver, language)})`,
                );
              }
              if (ping.scout_count > 0 && ping.scouts_total_silver > 0) {
                extraParts.push(
                  `${ping.scout_count} ${ping.scout_count === 1 ? "scout" : "scouts"} (${formatCompactSilver(ping.per_scout_silver, language)} ${isEs ? "c/u" : "ea"})`,
                );
              }

              return (
                <div
                  key={ping.id}
                  className="space-y-2.5 px-5 py-3.5 transition-colors hover:bg-white/[0.025]"
                >
                  {/* Row 1: Activity + Title + Actions */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="shrink-0 rounded border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 text-[11px] font-semibold text-zinc-200">
                          {activityLabel(ping.activity_type, language)}
                        </span>
                        <span className="truncate text-[13.5px] font-semibold text-zinc-50">
                          {ping.title}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-zinc-400">
                        <span className="tabular-nums text-zinc-500">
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
                          <span className="tabular-nums text-zinc-500">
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
                        className="rounded-lg border border-white/[0.09] bg-white/[0.05] p-1.5 text-zinc-300 transition-colors hover:border-white/[0.18] hover:bg-white/[0.1] hover:text-white"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyPingText(ping)}
                        title={t.copyTextBtn}
                        aria-label={t.copyTextBtn}
                        className={`rounded-lg border p-1.5 transition-colors ${
                          copiedPingId === ping.id
                            ? "border-[#52B788]/35 bg-[#52B788]/12 text-[#52B788]"
                            : "border-white/[0.1] bg-[#161619] text-zinc-200 hover:border-white/[0.2] hover:text-zinc-50"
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
                        className="rounded-lg border border-white/[0.1] bg-[#161619] p-1.5 text-zinc-300 transition-colors hover:border-[#D9535F]/40 hover:bg-[#D9535F]/12 hover:text-[#D9535F]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Hairline-aligned payout metrics */}
                  <div className="grid grid-cols-3 divide-x divide-white/[0.07] border-t border-white/[0.06] pt-2.5">
                    <div className="pr-3">
                      <div className="text-[11px] font-medium text-zinc-500">
                        {isEs ? "Grupo" : "Party"}
                      </div>
                      <div
                        className={`tabular-nums mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold ${
                          pingOverCap ? "text-[#D9535F]" : "text-zinc-100"
                        }`}
                      >
                        <Users className="h-3.5 w-3.5 text-zinc-500" />
                        <span>
                          {ping.party_cap !== null
                            ? `${ping.participants_count}/${ping.party_cap}`
                            : ping.participants_count}
                        </span>
                      </div>
                    </div>

                    <div className="px-3">
                      <div className="text-[11px] font-medium text-zinc-500">
                        {isEs ? "Cofre neto" : "Net chest"}
                      </div>
                      <div className="tabular-nums mt-0.5 text-[13px] font-semibold text-zinc-100">
                        {formatCompactSilver(ping.net_chest_silver, language)}
                      </div>
                    </div>

                    <div className="pl-3 text-right">
                      <div className="text-[11px] font-medium text-zinc-500">
                        {isEs ? "Por persona" : "Per person"}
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
    <div
      className={`combat-loot tabular-nums ${
        subTab === "solo"
          ? "flex h-[calc(100vh-106px)] min-h-[460px] flex-col"
          : ""
      }`}
    >
      <div className="shrink-0">
        <SubTabBar<CombatLootSubTab>
          activeTab={subTab}
          onChange={setSubTab}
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
      ) : (
        <div className="space-y-5 pt-4">
          {renderLiveParty()}
          {partyCount > 0 || chestPreview ? (
            renderPartyTopBar()
          ) : (
            <details>
              <summary className="mb-3 cursor-pointer text-[13px] font-medium text-zinc-400 hover:text-zinc-100">
                {isEs
                  ? "Revisar cofre o repartir botín manualmente"
                  : "Check chest or split loot manually"}
              </summary>
              {renderPartyTopBar()}
            </details>
          )}
          {auditReport && (
            <Panel className="overflow-hidden">{renderChestAudit()}</Panel>
          )}
          {pingHistory.length > 0 && (
            <Panel className="overflow-hidden">
              {renderPartyHistoryCard()}
            </Panel>
          )}
        </div>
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
                  {t.pasteChestBtn} (Ctrl+V)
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
                {(
                  [
                    ["2h", isEs ? "Últimas 2h" : "Last 2h"],
                    ["4h", isEs ? "Últimas 4h" : "Last 4h"],
                    ["8h", isEs ? "Últimas 8h" : "Last 8h"],
                    ["manual", isEs ? "Desde hora UTC" : "Since UTC"],
                    ["all", isEs ? "Todo" : "All"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTimePreset(key)}
                    className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      timePreset === key
                        ? "bg-zinc-50 font-semibold text-[#08080A]"
                        : "text-zinc-300 hover:bg-white/[0.07] hover:text-zinc-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                {timePreset === "manual" && (
                  <input
                    value={manualSinceUtc}
                    onChange={(e) => {
                      setManualSinceUtc(e.target.value);
                      if (/^\d{2}:\d{2}$/.test(e.target.value.trim())) {
                        setSessionUtcHHMM(e.target.value.trim());
                      }
                    }}
                    placeholder="18:00"
                    className="wl-input tabular-nums ml-1 w-24 rounded-lg px-2.5 py-1 text-[12px]"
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
                className="rounded-lg p-1.5 text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-50"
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

      {/* Step-by-step Repartir Loot Wizard */}
      {split && (
        <LootSplitWizard
          open
          language={language}
          server={server ?? playerSnapshot?.server ?? activeProfile?.server}
          contentTitle={contentTitle}
          activity={activity}
          initialChestSilver={split.silver}
          initialParticipants={
            split.names.length || defaultPartySizeForActivity(activity)
          }
          initialParticipantNames={split.names}
          defaultScoutFixedPay={
            activeProfile?.economy.default_scout_fixed_pay ?? 1_500_000
          }
          missingPlayers={split.missing}
          onClose={() => setSplit(null)}
          onNotify={onNotify}
          onSplitSaved={handleSplitSaved}
        />
      )}
    </div>
  );
}
