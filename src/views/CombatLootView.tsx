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
  Flame,
  Heart,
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
import { ChestIcon } from "../components/ChestIcon";
import {
  LootSplitWizard,
  pingRecordToCardData,
  ReceiptExportActions,
  SplitSummaryCard,
  type MissingPlayerAlert,
} from "../components/LootSplitWizard";
import {
  InlineEmptyState,
  Panel,
  SubTabBar,
} from "../components/ui";
import {
  ACTIVITY_PARTY_CAP,
  activityLabel,
  defaultPartySizeForActivity,
  formatCompactSilver,
  formatSilver,
  TEXT,
} from "../lib/i18n";
import { formatReceiptDiscordText } from "../lib/splitReceipt";
import {
  computeSilverPerHour,
  createIdleLiveSession,
  formatDurationHms,
  hasLiveSessionActivity,
  loadLiveSession,
  normalizeLiveSession,
  saveLiveSession,
  subscribeCombatLootUpdates,
  subscribeListenerStatus,
  subscribeLiveSessionUpdates,
  type ChestRarity,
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

interface PlayerCombatMetrics {
  weaponId?: string;
  role?: string;
  damage: number;
  healing: number;
}

type TimePreset = "2h" | "4h" | "8h" | "manual" | "all";
type RowFilter = "all" | "missing" | "clear";

interface ChestMeta {
  key: ChestRarity;
  labelEs: string;
  labelEn: string;
  rarityEs: string;
  rarityEn: string;
  barCls: string;
  textCls: string;
  tileActiveCls: string;
  badgeCls: string;
}

const CHEST_RARITIES: ChestMeta[] = [
  {
    key: "green",
    labelEs: "Verde",
    labelEn: "Green",
    rarityEs: "Poco común",
    rarityEn: "Uncommon",
    barCls: "bg-[#52B788]/75",
    textCls: "text-zinc-200",
    tileActiveCls:
      "border-white/[0.14] bg-[#161619] hover:border-white/[0.22]",
    badgeCls: "bg-white/[0.06] text-zinc-300 border-white/[0.1]",
  },
  {
    key: "blue",
    labelEs: "Azul",
    labelEn: "Blue",
    rarityEs: "Raro",
    rarityEn: "Rare",
    barCls: "bg-zinc-400",
    textCls: "text-zinc-200",
    tileActiveCls:
      "border-white/[0.14] bg-[#161619] hover:border-white/[0.22]",
    badgeCls: "bg-white/[0.06] text-zinc-300 border-white/[0.1]",
  },
  {
    key: "purple",
    labelEs: "Morado",
    labelEn: "Purple",
    rarityEs: "Épico",
    rarityEn: "Epic",
    barCls: "bg-zinc-300",
    textCls: "text-zinc-200",
    tileActiveCls:
      "border-white/[0.14] bg-[#161619] hover:border-white/[0.22]",
    badgeCls: "bg-white/[0.06] text-zinc-300 border-white/[0.1]",
  },
  {
    key: "gold",
    labelEs: "Dorado",
    labelEn: "Gold",
    rarityEs: "Legendario",
    rarityEn: "Legendary",
    barCls: "bg-[#D4B475]",
    textCls: "text-[#D4B475]",
    tileActiveCls:
      "border-white/[0.14] bg-[#161619] hover:border-white/[0.22]",
    badgeCls: "bg-white/[0.06] text-zinc-300 border-white/[0.1]",
  },
];

const ARTIFACT_RELIC_ITEMS = [
  {
    key: "runes" as const,
    itemId: "T4_RUNE",
    tint: "text-zinc-300",
    frameCls: "border-white/[0.08] bg-[#111113]",
  },
  {
    key: "souls" as const,
    itemId: "T4_SOUL",
    tint: "text-zinc-300",
    frameCls: "border-white/[0.08] bg-[#111113]",
  },
  {
    key: "relics" as const,
    itemId: "T4_RELIC",
    tint: "text-zinc-300",
    frameCls: "border-white/[0.08] bg-[#111113]",
  },
];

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

const FALLBACK_WEAPON_POOL = [
  "T8_2H_CLEAVER_HELL",
  "T8_MAIN_MACE_HELL",
  "T8_2H_HOLYSTAFF_HELL",
  "T8_2H_LONGBOW",
  "T8_MAIN_CURSEDSTAFF_AVALON",
  "T8_2H_ENIGMATICORB_MORGANA",
];

function hashPlayerIndex(name: string): number {
  let acc = 0;
  for (let i = 0; i < name.length; i += 1) {
    acc = (acc * 31 + name.charCodeAt(i)) >>> 0;
  }
  return acc % FALLBACK_WEAPON_POOL.length;
}

function formatCompactStat(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.trunc(val));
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
  weaponId: string;
  role?: string;
  damage: number;
  healing: number;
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
    if (subTab !== "solo" || session.status !== "active" || !session.startedAt) {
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
  const silverPerHour = computeSilverPerHour(
    session.estimatedSilver,
    effectiveElapsedMs,
  );
  const totalChests =
    session.chests.green +
    session.chests.blue +
    session.chests.purple +
    session.chests.gold;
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
  const [combatMetrics, setCombatMetrics] = useState<
    Record<string, PlayerCombatMetrics>
  >({});
  const [liveCombatLoot, setLiveCombatLoot] =
    useState<CombatLootLiveUpdate | null>(null);

  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);

  const [resolvedIcons, setResolvedIcons] = useState<Record<string, string>>(
    {},
  );
  const resolvingRef = useRef<Set<string>>(new Set());

  const [rowFilter, setRowFilter] = useState<RowFilter>("all");
  const [chestModalOpen, setChestModalOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardKey, setWizardKey] = useState(0);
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

  useEffect(() => {
    if (!liveCombatLoot) return;
    setCombatMetrics((prev) => {
      const next: Record<string, PlayerCombatMetrics> = { ...prev };
      for (const member of liveCombatLoot.party_members) {
        const key = member.player_name.toLowerCase();
        const existing = next[key];
        next[key] = {
          weaponId: member.weapon_id ?? existing?.weaponId,
          role: existing?.role,
          damage: member.damage,
          healing: member.healing,
        };
      }
      return next;
    });
  }, [liveCombatLoot]);

  const liveLootEvents = useMemo<ExternalLootEvent[]>(() => {
    if (!liveCombatLoot) return [];
    const sourceLabel = isEs ? "En vivo" : "Live";
    const events: ExternalLootEvent[] = [];
    for (const member of liveCombatLoot.party_members) {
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
  }, [liveCombatLoot, isEs]);

  const liveLootSignature = useMemo(
    () =>
      liveLootEvents
        .map(
          (e) =>
            `${e.player}:${e.item_id ?? e.item_name}:${e.quantity}:${e.estimated_value}`,
        )
        .join("|"),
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
      if (!hasChest && liveEvs.length === 0) {
        setChestPreview(null);
        setAuditReport(null);
        return;
      }

      setBusy(true);
      try {
        const chestRes = hasChest
          ? await api.parseChestLog(params.chestRaw, params.filter)
          : {
              entries: [],
              detected_language: null,
              total_deposits: 0,
              total_withdrawals: 0,
              warnings: [],
              time_filter: null,
            };
        setChestPreview(hasChest ? chestRes : null);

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
    if (!rawChestLog.trim() && liveLootEvents.length === 0) {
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
      onNotify(
        isEs ? "Cofre pegado y revisado." : "Chest pasted and checked.",
      );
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
    setCombatMetrics({});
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
    const seenKeys = new Set<string>();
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
        seenKeys.add(key);
        const items = itemsByPlayer.get(key) ?? [];
        const withdrawals = withdrawalsByPlayer.get(key) ?? [];
        const metrics = combatMetrics[key];

        const isSelf =
          playerSnapshot &&
          playerSnapshot.name.toLowerCase() === key &&
          playerSnapshot.latest_equipment.MainHand?.Type;

        const firstItemIcon = items
          .map((it) => resolveIconForItem(it))
          .find((id) => id.length > 0);

        const weaponId =
          metrics?.weaponId ||
          (isSelf ? playerSnapshot!.latest_equipment.MainHand!.Type : "") ||
          firstItemIcon ||
          FALLBACK_WEAPON_POOL[hashPlayerIndex(p.player_name)];

        const lootedItems = items.filter((i) => i.quantity_looted > 0);
        const depositedItems = items.filter((i) => i.quantity_deposited > 0);
        const missingItems = items.filter((i) => i.quantity_missing > 0);
        const hasIssue = p.total_missing > 0 || withdrawals.length > 0;

        rows.push({
          playerName: p.player_name,
          weaponId,
          role: metrics?.role,
          damage: metrics?.damage ?? 0,
          healing: metrics?.healing ?? 0,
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

    if (liveCombatLoot) {
      for (const member of liveCombatLoot.party_members) {
        const key = member.player_name.toLowerCase();
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const isSelf =
          playerSnapshot &&
          playerSnapshot.name.toLowerCase() === key &&
          playerSnapshot.latest_equipment.MainHand?.Type;
        const weaponId =
          member.weapon_id ||
          (isSelf ? playerSnapshot!.latest_equipment.MainHand!.Type : "") ||
          FALLBACK_WEAPON_POOL[hashPlayerIndex(member.player_name)];

        rows.push({
          playerName: member.player_name,
          weaponId,
          role: undefined,
          damage: member.damage,
          healing: member.healing,
          lootedItems: [],
          depositedItems: [],
          missingItems: [],
          withdrawals: [],
          totalLooted: 0,
          totalDeposited: 0,
          totalMissing: 0,
          missingSilver: 0,
          hasIssue: false,
        });
      }
    }

    return rows.sort((a, b) => {
      if (a.hasIssue !== b.hasIssue) return a.hasIssue ? -1 : 1;
      if (b.missingSilver !== a.missingSilver) {
        return b.missingSilver - a.missingSilver;
      }
      return b.damage + b.healing - (a.damage + a.healing);
    });
  }, [
    auditReport,
    combatMetrics,
    liveCombatLoot,
    playerSnapshot,
    resolveIconForItem,
  ]);

  const maxDamage = useMemo(
    () => Math.max(1, ...playerRows.map((r) => r.damage)),
    [playerRows],
  );
  const maxHealing = useMemo(
    () => Math.max(1, ...playerRows.map((r) => r.healing)),
    [playerRows],
  );

  const visibleRows = useMemo(() => {
    if (rowFilter === "missing") return playerRows.filter((r) => r.hasIssue);
    if (rowFilter === "clear") return playerRows.filter((r) => !r.hasIssue);
    return playerRows;
  }, [playerRows, rowFilter]);

  const activeChestSilver = useMemo(() => {
    if (auditReport) {
      const depositedSum = auditReport.items.reduce(
        (sum, item) => sum + item.quantity_deposited * item.estimated_unit_value,
        0,
      );
      if (depositedSum > 0) return depositedSum;
      const lootedSum = auditReport.items.reduce(
        (sum, item) => sum + item.quantity_looted * item.estimated_unit_value,
        0,
      );
      if (lootedSum > 0) return lootedSum;
    }
    if (!liveCombatLoot) return 0;
    return liveCombatLoot.party_members.reduce(
      (partySum, member) =>
        partySum +
        member.looted_items.reduce(
          (itemSum, item) =>
            itemSum + item.quantity * item.estimated_unit_value,
          0,
        ),
      0,
    );
  }, [auditReport, liveCombatLoot]);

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
  const partyCap = ACTIVITY_PARTY_CAP[activity];
  const partyCount = playerRows.length;
  const isAtCap = partyCap !== null && partyCount === partyCap;
  const isOverCap = partyCap !== null && partyCount > partyCap;
  const partyFillPct =
    partyCap !== null && partyCap > 0
      ? Math.min(100, Math.round((partyCount / partyCap) * 100))
      : 0;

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
          isEs
            ? "Detección en vivo activada."
            : "Live detection enabled.",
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
        const displaySilver =
          lootedSilver > 0 ? lootedSilver : depositedSilver;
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
        parts.push(`~${formatCompactSilver(displaySilver, language)} ${currency}`);
      }
      if (row.totalMissing > 0) {
        const missingNote =
          row.missingSilver > 0
            ? `${isEs ? "Faltan" : "Missing"} ${row.totalMissing} (~${formatCompactSilver(row.missingSilver, language)} ${currency})`
            : `${isEs ? "Faltan" : "Missing"} ${row.totalMissing}`;
        parts.push(missingNote);
      } else if (row.withdrawals.length > 0) {
        const wdTotal = row.withdrawals.reduce((s, w) => s + w.net_withdrawn, 0);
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

    const ok = await copyToClipboard(lines.join("\n"));
    if (!ok) return;
    setCopiedSummary(true);
    onNotify(t.copied);
    setTimeout(() => setCopiedSummary(false), 1800);
  }

  function openSplitWizard() {
    setWizardKey((k) => k + 1);
    setWizardOpen(true);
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
    return (
      <div className="flex flex-wrap items-center gap-2">
        {session.zoneName && (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
            <MapPin className="h-3.5 w-3.5 text-zinc-500" />
            <span className="max-w-[220px] truncate">{session.zoneName}</span>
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

  function renderSoloKpiStrip() {
    return (
      <section className="wl-animate-card grid grid-cols-2 gap-y-5 border-b border-white/[0.08] py-4 sm:grid-cols-4 sm:gap-0 sm:divide-x sm:divide-white/[0.08]">
        <div className="pr-4 sm:pr-6">
          <div className="text-[12px] font-medium text-zinc-400">
            {isEs ? "Tiempo" : "Time"}
          </div>
          <div className="font-display tabular-nums mt-1.5 text-3xl font-semibold leading-none tracking-[-0.02em] text-white xl:text-4xl">
            {formatDurationHms(effectiveElapsedMs)}
          </div>
        </div>

        <div className="pr-4 sm:px-6">
          <div className="text-[12px] font-medium text-zinc-400">
            {t.homeSessionSilver}
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              title={formatSilver(session.estimatedSilver, language)}
              className="font-display tabular-nums text-3xl font-semibold leading-none tracking-[-0.02em] text-[#D4B475] xl:text-4xl"
            >
              {session.estimatedSilver >= 1_000_000
                ? formatCompactSilver(session.estimatedSilver, language)
                : formatSilver(session.estimatedSilver, language)}
            </span>
            <span className="text-[12.5px] font-medium text-zinc-500">
              {isEs ? "plata" : "silver"}
            </span>
          </div>
        </div>

        <div className="pr-4 sm:px-6">
          <div className="text-[12px] font-medium text-zinc-400">
            {isEs ? "Plata/h" : "Silver/h"}
          </div>
          <div className="font-display tabular-nums mt-1.5 text-3xl font-semibold leading-none tracking-[-0.02em] text-zinc-100 xl:text-4xl">
            {effectiveElapsedMs < 60_000
              ? "—"
              : `${formatCompactSilver(silverPerHour, language)}/h`}
          </div>
        </div>

        <div className="sm:pl-6">
          <div className="text-[12px] font-medium text-zinc-400">
            {isEs ? "Mazmorras" : "Dungeons"}
          </div>
          <div className="font-display tabular-nums mt-1.5 text-3xl font-semibold leading-none tracking-[-0.02em] text-zinc-100 xl:text-4xl">
            {session.dungeonsCompleted}
          </div>
        </div>
      </section>
    );
  }

  function renderSoloChestsCard() {
    return (
      <section className="wl-animate-card space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
              {t.homeChestsTitle}
            </h3>
            <span className="tabular-nums text-[12.5px] font-medium text-zinc-500">
              {totalChests}
            </span>
          </div>

          {totalChests > 0 && (
            <div className="flex h-1.5 w-44 overflow-hidden rounded-full bg-white/[0.08]">
              {CHEST_RARITIES.map((rarity) => {
                const count = session.chests[rarity.key];
                if (count === 0) return null;
                const pct = (count / totalChests) * 100;
                return (
                  <div
                    key={rarity.key}
                    className={`wl-animate-bar wl-bar-smooth h-full ${rarity.barCls}`}
                    style={{ width: `${pct}%` }}
                  />
                );
              })}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          {CHEST_RARITIES.map((rarity) => {
            const count = session.chests[rarity.key];
            const sharePct =
              totalChests > 0 ? Math.round((count / totalChests) * 100) : 0;
            const label = isEs ? rarity.labelEs : rarity.labelEn;
            const raritySub = isEs ? rarity.rarityEs : rarity.rarityEn;

            return (
              <div
                key={rarity.key}
                className={`relative flex flex-col justify-between overflow-hidden rounded-lg border p-4 transition-colors ${
                  count > 0
                    ? rarity.tileActiveCls
                    : "border-white/[0.08] bg-[#111113] hover:border-white/[0.15]"
                }`}
              >
                <div className="flex items-center gap-4">
                  <ChestIcon rarity={rarity.key} size={62} alt={label} />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={`truncate text-[13.5px] font-semibold leading-tight ${rarity.textCls}`}
                      >
                        {label}
                      </span>
                      {totalChests > 0 && count > 0 && (
                        <span className="tabular-nums shrink-0 text-[11.5px] font-medium text-zinc-400">
                          {sharePct}%
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-500">
                      {raritySub}
                    </div>
                    <div
                      className={`font-display tabular-nums mt-2 text-2xl font-semibold leading-none tracking-[-0.02em] xl:text-[28px] ${
                        count > 0 ? "text-white" : "text-zinc-400"
                      }`}
                    >
                      {count}
                    </div>
                  </div>
                </div>

                {count > 0 && (
                  <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                    <div
                      className={`wl-animate-bar wl-bar-smooth h-full rounded-full ${rarity.barCls}`}
                      style={{ width: `${sharePct}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  function renderSoloBagsCard() {
    return (
      <section className="wl-animate-card space-y-3.5 border-t border-white/[0.08] pt-5">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
            {t.homeLootBagsTitle}
          </h3>
        </div>

        <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]">
          {/* Bags & Total Items */}
          <div className="grid grid-cols-2 divide-x divide-white/[0.08] border-b border-white/[0.08]">
            <div className="px-4 py-3.5">
              <div className="text-[12px] font-medium text-zinc-400">
                {t.homeBagsOpened}
              </div>
              <div className="font-display tabular-nums mt-1.5 text-2xl font-semibold leading-none tracking-[-0.02em] text-zinc-100">
                {session.lootBags.bagsOpened}
              </div>
            </div>

            <div className="px-4 py-3.5">
              <div className="text-[12px] font-medium text-zinc-400">
                {t.homeBagItems}
              </div>
              <div className="font-display tabular-nums mt-1.5 text-2xl font-semibold leading-none tracking-[-0.02em] text-zinc-100">
                {session.lootBags.itemsCount}
              </div>
            </div>
          </div>

          {/* Hairline-separated Rune / Soul / Relic Counters */}
          <div className="grid grid-cols-3 divide-x divide-white/[0.08]">
            {ARTIFACT_RELIC_ITEMS.map((entry) => {
              const label =
                entry.key === "runes"
                  ? t.homeRunes
                  : entry.key === "souls"
                    ? t.homeSouls
                    : t.homeRelics;
              const value = session.lootBags[entry.key];

              return (
                <div
                  key={entry.key}
                  className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.02]"
                >
                  <AlbionItemIcon
                    itemId={entry.itemId}
                    size={36}
                    alt={label}
                    className="shrink-0 !border-0 !bg-transparent"
                  />
                  <div className="min-w-0">
                    <div
                      className={`truncate text-[11.5px] font-medium ${entry.tint}`}
                    >
                      {label}
                    </div>
                    <div
                      className={`font-display tabular-nums mt-1 text-xl font-semibold leading-none tracking-[-0.02em] ${
                        value > 0 ? "text-zinc-100" : "text-zinc-500"
                      }`}
                    >
                      {value}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    );
  }

  function renderSoloLootColumns() {
    return (
      <div className="grid h-full grid-cols-1 gap-5 md:grid-cols-2">
        {/* Recent Pickups Feed */}
        <Panel className="flex min-h-[380px] flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
              {t.homeRecentPickupsTitle}
            </h3>
            <span className="tabular-nums text-[12px] font-medium text-zinc-500">
              {session.recentPickups.length}
            </span>
          </div>

          {session.recentPickups.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-5 py-12 text-center text-[13px] text-zinc-500">
              {isEs ? "Sin objetos recogidos aún." : "No pickups yet."}
            </div>
          ) : (
            <div className="max-h-[480px] flex-1 divide-y divide-white/[0.06] overflow-y-auto">
              {session.recentPickups.map((item) => {
                const itemName = isEs ? item.nameEs : item.nameEn;
                const sourceLabel =
                  item.source === "chest"
                    ? t.homeSourceChest
                    : item.source === "bag"
                      ? t.homeSourceBag
                      : t.homeSourcePickup;

                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.025]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="relative shrink-0">
                        <AlbionItemIcon
                          itemId={item.itemId}
                          quality={item.quality}
                          size={38}
                          alt={itemName}
                        />
                        <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-[#09090B] px-1 py-0.5 text-[10px] font-bold leading-none text-zinc-100">
                          ×{item.quantity}
                        </span>
                      </div>

                      <div className="min-w-0">
                        <div
                          title={itemName}
                          className="truncate text-[13px] font-medium text-zinc-100"
                        >
                          {itemName}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-zinc-500">
                          {sourceLabel}
                        </div>
                      </div>
                    </div>

                    <div className="tabular-nums shrink-0 text-right text-[13px] font-semibold text-[#D4B475]">
                      {item.estimatedSilver > 0
                        ? formatCompactSilver(item.estimatedSilver, language)
                        : "—"}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>

        {/* Highlighted / Top Drops Feed */}
        <Panel className="flex min-h-[380px] flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
              {t.homeHighlightedLootTitle}
            </h3>
            <span className="tabular-nums text-[12px] font-medium text-zinc-500">
              {session.highlightedLoot.length}
            </span>
          </div>

          {session.highlightedLoot.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-5 py-12 text-center text-[13px] text-zinc-500">
              {t.homeHighlightedLootEmpty}
            </div>
          ) : (
            <div className="max-h-[480px] flex-1 divide-y divide-white/[0.06] overflow-y-auto">
              {session.highlightedLoot.map((item) => {
                const itemName = isEs ? item.nameEs : item.nameEn;
                const sourceLabel =
                  item.source === "chest"
                    ? t.homeSourceChest
                    : item.source === "bag"
                      ? t.homeSourceBag
                      : t.homeSourcePickup;

                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.025]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="relative shrink-0">
                        <AlbionItemIcon
                          itemId={item.itemId}
                          quality={item.quality}
                          size={40}
                          alt={itemName}
                        />
                        {item.quantity > 1 && (
                          <span className="tabular-nums absolute -right-1 -bottom-1 rounded border border-white/[0.14] bg-[#09090B] px-1 py-0.5 text-[10px] font-bold leading-none text-zinc-100">
                            ×{item.quantity}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0">
                        <div
                          title={itemName}
                          className="truncate text-[13px] font-medium text-zinc-100"
                        >
                          {itemName}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-zinc-500">
                          {sourceLabel}
                        </div>
                      </div>
                    </div>

                    <div className="tabular-nums shrink-0 text-right text-[13.5px] font-semibold text-[#D4B475]">
                      {formatCompactSilver(item.estimatedSilver, language)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>
    );
  }

  // ── PARTY TAB RENDERERS ───────────────────────────────────────────────────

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

            <button
              type="button"
              onClick={openSplitWizard}
              className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px] font-semibold"
            >
              <Coins className="h-4 w-4 text-zinc-900" />
              <span>{t.splitLootBtn}</span>
            </button>

            {playerRows.length > 0 && (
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

  function renderPartyKpiStrip() {
    return (
      <section className="wl-animate-card grid grid-cols-1 gap-y-5 border-b border-white/[0.08] pb-5 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-white/[0.08]">
        {/* KPI 1: Plata acumulada (strictly read-only calculated total) */}
        <div className="sm:pr-6">
          <div className="text-[12px] font-medium text-zinc-400">
            {t.accumulatedSilver}
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-display tabular-nums text-2xl font-semibold leading-none tracking-[-0.02em] text-[#D4B475] xl:text-3xl">
              {formatSilver(activeChestSilver, language)}
            </span>
            <span className="text-[12.5px] font-medium text-zinc-500">
              {isEs ? "plata" : "silver"}
            </span>
          </div>
        </div>

        {/* KPI 2: Participantes */}
        <div className="sm:px-6">
          <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-zinc-400">
            <span>{t.participantsLabel}</span>
            {isOverCap ? (
              <span className="tabular-nums text-[11.5px] font-semibold text-[#D9535F]">
                +{partyCount - partyCap} {isEs ? "extra" : "over"}
              </span>
            ) : isAtCap ? (
              <span className="text-[11.5px] font-semibold text-zinc-200">
                {isEs ? "Completo" : "Full"}
              </span>
            ) : partyCap === null ? (
              <span className="text-[11.5px] text-zinc-500">
                {isEs ? "Abierto" : "Open"}
              </span>
            ) : null}
          </div>
          <div className="tabular-nums mt-1.5 flex items-baseline gap-1.5 leading-none">
            <span
              className={`font-display text-2xl font-semibold tracking-[-0.02em] xl:text-3xl ${
                isOverCap ? "text-[#D9535F]" : "text-white"
              }`}
            >
              {partyCount}
            </span>
            {partyCap !== null && (
              <span className="text-[15px] font-medium text-zinc-500">
                / {partyCap}
              </span>
            )}
            {chestPreview && (
              <span className="ml-1 truncate text-[12px] font-medium text-zinc-400">
                · +{chestPreview.total_deposits}{" "}
                {isEs ? "en cofre" : "in chest"}
              </span>
            )}
          </div>
          {partyCap !== null && partyCount > 0 && (
            <div className="mt-2.5 h-1 w-full max-w-[260px] overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className={`wl-bar-smooth h-full rounded-full ${
                  isOverCap ? "bg-[#D9535F]" : "bg-zinc-200"
                }`}
                style={{ width: `${partyFillPct}%` }}
              />
            </div>
          )}
        </div>

        {/* KPI 3: Faltantes */}
        <div className="sm:pl-6">
          <div className="text-[12px] font-medium text-zinc-400">
            {t.missingLabel}
          </div>
          <div className="tabular-nums mt-1.5 flex items-baseline gap-2 leading-none">
            {missingPlayersAlert.length > 0 ? (
              <>
                <span className="font-display text-2xl font-semibold tracking-[-0.02em] text-[#D9535F] xl:text-3xl">
                  {missingPlayersAlert.length}
                </span>
                <span className="truncate text-[12.5px] font-medium text-[#D9535F]/85">
                  {isEs
                    ? missingPlayersAlert.length === 1
                      ? "pendiente"
                      : "pendientes"
                    : "pending"}
                </span>
              </>
            ) : (
              <span className="font-display text-2xl font-semibold tracking-[-0.02em] text-zinc-100 xl:text-3xl">
                {playerRows.length > 0
                  ? isEs
                    ? "Al día"
                    : "All clear"
                  : "—"}
              </span>
            )}
          </div>
        </div>
      </section>
    );
  }

  function renderPartyRosterCard() {
    const isLiveDetectionOn = Boolean(
      listenerStatus?.enabled && !isListenerDisabled && !needsPermission,
    );

    return (
      <div className="relative flex flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-[15px] font-semibold text-zinc-100">
              {isEs ? "Resumen por jugador" : "Player summary"}
            </h3>
            {liveCombatLoot?.connected && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-[#52B788]/30 bg-[#52B788]/10 px-2 py-0.5 text-[11.5px] font-semibold text-[#52B788]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#52B788]" />
                <span>{isEs ? "En vivo" : "Live"}</span>
              </span>
            )}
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

        {playerRows.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            {isLiveDetectionOn ? (
              <div className="flex items-center gap-2.5 text-[14px] font-medium text-zinc-300">
                <span className="inline-flex h-2 w-2 rounded-full bg-[#52B788] ring-2 ring-[#52B788]/25" />
                <span>
                  {isEs
                    ? "Esperando botín del grupo..."
                    : "Waiting for party loot..."}
                </span>
              </div>
            ) : (
              <>
                <p className="max-w-sm text-[14px] font-medium text-zinc-200">
                  {isEs
                    ? "Activa la detección para registrar el botín del grupo en tiempo real"
                    : "Enable detection to track party loot in real time"}
                </p>
                <button
                  type="button"
                  disabled={enablingCapture}
                  onClick={() => void handleEnableLiveDetection()}
                  className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
                >
                  {isEs ? "Activar detección" : "Enable detection"}
                </button>
                <p className="text-[12px] text-zinc-500">
                  {isEs
                    ? "Usa «Pegar Cofre» arriba para comparar con el cofre del gremio."
                    : "Use «Paste Chest» above to compare against the guild chest."}
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-white/[0.09] bg-white/[0.025] text-[12px] font-medium text-zinc-300">
                  <th className="py-2.5 pr-3 pl-5">{t.colPlayer}</th>
                  <th className="px-3 py-2.5">{t.colDamageHeal}</th>
                  <th className="px-3 py-2.5">{t.colLooted}</th>
                  <th className="px-3 py-2.5">{t.colDeposited}</th>
                  <th className="py-2.5 pr-5 pl-3">{t.colMissing}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.07]">
                {visibleRows.map((row) => {
                  const dmgPct =
                    row.damage > 0
                      ? Math.max(8, Math.round((row.damage / maxDamage) * 100))
                      : 0;
                  const healPct =
                    row.healing > 0
                      ? Math.max(
                          8,
                          Math.round((row.healing / maxHealing) * 100),
                        )
                      : 0;

                  return (
                    <tr
                      key={row.playerName}
                      className={`align-top transition-colors ${
                        row.hasIssue
                          ? "bg-[#D9535F]/[0.06] hover:bg-[#D9535F]/[0.1]"
                          : "hover:bg-white/[0.025]"
                      }`}
                    >
                      <td className="py-3 pr-3 pl-5">
                        <div className="flex items-center gap-2.5">
                          <AlbionItemIcon
                            itemId={row.weaponId}
                            size={36}
                            alt={row.playerName}
                          />
                          <div className="min-w-0">
                            <div
                              className={`truncate text-[13.5px] font-semibold ${
                                row.hasIssue ? "text-[#D9535F]" : "text-zinc-50"
                              }`}
                            >
                              {row.playerName}
                            </div>
                            {row.role && (
                              <span className="mt-0.5 inline-block rounded border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">
                                {row.role}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3">
                        {row.damage > 0 || row.healing > 0 ? (
                          <div className="w-36 space-y-1.5">
                            {row.damage > 0 && (
                              <div>
                                <div className="tabular-nums flex items-center justify-between text-[12px]">
                                  <span className="inline-flex items-center gap-1 text-zinc-200">
                                    <Flame className="h-3 w-3 text-zinc-400" />
                                    {formatCompactStat(row.damage)}
                                  </span>
                                </div>
                                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full bg-zinc-200"
                                    style={{ width: `${dmgPct}%` }}
                                  />
                                </div>
                              </div>
                            )}
                            {row.healing > 0 && (
                              <div>
                                <div className="tabular-nums flex items-center justify-between text-[12px]">
                                  <span className="inline-flex items-center gap-1 text-zinc-300">
                                    <Heart className="h-3 w-3 text-zinc-500" />
                                    {formatCompactStat(row.healing)}
                                  </span>
                                </div>
                                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full bg-zinc-500"
                                    style={{ width: `${healPct}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[12.5px] text-zinc-400">—</span>
                        )}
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
                                      {formatLootName(item.item_name, item.enchantment)}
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
                                  {w.net_withdrawn} {formatLootName(w.item_name, w.enchantment)}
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
                            · −{formatCompactSilver(ping.bank_repair_silver, language)}{" "}
                            {isEs ? "reparación" : "repair"}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setViewingPing(ping)}
                        title={
                          isEs ? "Ver comprobante" : "View receipt"
                        }
                        aria-label={
                          isEs ? "Ver comprobante" : "View receipt"
                        }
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
    <div className="space-y-5 pb-8">
      <SubTabBar<CombatLootSubTab>
        activeTab={subTab}
        onChange={setSubTab}
        tabs={[
          {
            id: "solo",
            label: t.combatTabSolo,
            icon: User,
            badge: isSessionActive ? (isEs ? "En vivo" : "Live") : undefined,
            badgeTone: "emerald",
          },
          {
            id: "party",
            label: t.combatTabParty,
            icon: Users,
            badge:
              missingPlayersAlert.length > 0
                ? missingPlayersAlert.length
                : partyCount > 0
                  ? partyCount
                  : undefined,
            badgeTone: missingPlayersAlert.length > 0 ? "rose" : "neutral",
          },
        ]}
        right={renderLiveStatusCluster(subTab === "solo")}
      />

      {subTab === "solo" ? (
        <div className="space-y-6">
          {renderSoloKpiStrip()}
          <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
            <div className="space-y-6 xl:col-span-5">
              {renderSoloChestsCard()}
              {renderSoloBagsCard()}
            </div>
            <div className="xl:col-span-7">{renderSoloLootColumns()}</div>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {renderPartyTopBar()}
          {renderPartyKpiStrip()}
          <div className="grid min-h-[calc(100vh-290px)] grid-cols-1 items-stretch gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(380px,0.85fr)]">
            <Panel className="flex min-w-0 flex-col overflow-hidden">
              {renderPartyRosterCard()}
            </Panel>
            <Panel className="flex min-w-0 flex-col overflow-hidden">
              {renderPartyHistoryCard()}
            </Panel>
          </div>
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
      <LootSplitWizard
        key={wizardKey}
        open={wizardOpen}
        language={language}
        server={server ?? playerSnapshot?.server ?? activeProfile?.server}
        contentTitle={contentTitle}
        activity={activity}
        initialChestSilver={activeChestSilver}
        initialParticipants={
          playerRows.length > 0
            ? playerRows.length
            : defaultPartySizeForActivity(activity)
        }
        initialParticipantNames={playerRows.map((row) => row.playerName)}
        defaultScoutFixedPay={
          activeProfile?.economy.default_scout_fixed_pay ?? 1_500_000
        }
        missingPlayers={missingPlayersAlert}
        onClose={() => setWizardOpen(false)}
        onNotify={onNotify}
        onSplitSaved={handleSplitSaved}
      />
    </div>
  );
}
