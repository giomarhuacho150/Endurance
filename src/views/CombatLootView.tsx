import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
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
  Plus,
  RotateCcw,
  ShieldAlert,
  Skull,
  Trash2,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { ChestIcon } from "../components/ChestIcon";
import {
  LootSplitWizard,
  pingRecordToCardData,
  SplitSummaryCard,
  type MissingPlayerAlert,
} from "../components/LootSplitWizard";
import { SilverInput } from "../components/SilverInput";
import {
  CustomizableCard,
  CustomizeBanner,
  CustomizeToggleButton,
  InlineEmptyState,
  PageHeader,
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
import { getCardTintPreset, useSectionLayout } from "../lib/layoutPrefs";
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
  activeProfile: GuildProfile | null;
  playerSnapshot: PlayerProfileSnapshot | null;
  onOpenSettings?: () => void;
  onNotify: (msg: string) => void;
}

type CombatLootSubTab = "solo" | "party";

interface LootSourceBatch {
  id: string;
  name: string;
  raw: string;
}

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

const SOLO_DEFAULT_ORDER = ["overview", "chests", "bags", "loot"] as const;
const PARTY_DEFAULT_ORDER = ["session", "roster", "split", "history"] as const;

const CHEST_RARITIES: ChestMeta[] = [
  {
    key: "green",
    labelEs: "Verde",
    labelEn: "Green",
    rarityEs: "Poco común",
    rarityEn: "Uncommon",
    barCls: "bg-gradient-to-r from-emerald-500 to-emerald-300",
    textCls: "text-emerald-300",
    tileActiveCls:
      "border-emerald-400/28 bg-emerald-500/[0.06] hover:border-emerald-400/45",
    badgeCls: "bg-emerald-400/12 text-emerald-300 border-emerald-400/25",
  },
  {
    key: "blue",
    labelEs: "Azul",
    labelEn: "Blue",
    rarityEs: "Raro",
    rarityEn: "Rare",
    barCls: "bg-gradient-to-r from-sky-500 to-sky-300",
    textCls: "text-sky-300",
    tileActiveCls:
      "border-sky-400/28 bg-sky-500/[0.06] hover:border-sky-400/45",
    badgeCls: "bg-sky-400/12 text-sky-300 border-sky-400/25",
  },
  {
    key: "purple",
    labelEs: "Morado",
    labelEn: "Purple",
    rarityEs: "Épico",
    rarityEn: "Epic",
    barCls: "bg-gradient-to-r from-purple-500 to-fuchsia-300",
    textCls: "text-purple-300",
    tileActiveCls:
      "border-purple-400/30 bg-purple-500/[0.07] hover:border-purple-400/48",
    badgeCls: "bg-purple-400/14 text-purple-300 border-purple-400/30",
  },
  {
    key: "gold",
    labelEs: "Dorado",
    labelEn: "Gold",
    rarityEs: "Legendario",
    rarityEn: "Legendary",
    barCls: "bg-gradient-to-r from-amber-500 to-yellow-300",
    textCls: "text-amber-300",
    tileActiveCls:
      "border-amber-400/32 bg-amber-500/[0.07] hover:border-amber-400/50",
    badgeCls: "bg-amber-400/14 text-amber-300 border-amber-400/30",
  },
];

const ARTIFACT_RELIC_ITEMS = [
  {
    key: "runes" as const,
    itemId: "T4_RUNE",
    tint: "text-sky-300",
    frameCls:
      "border-sky-400/30 bg-sky-500/[0.08] shadow-[0_4px_16px_rgba(56,189,248,0.14)]",
  },
  {
    key: "souls" as const,
    itemId: "T4_SOUL",
    tint: "text-purple-300",
    frameCls:
      "border-purple-400/30 bg-purple-500/[0.09] shadow-[0_4px_16px_rgba(192,132,252,0.15)]",
  },
  {
    key: "relics" as const,
    itemId: "T4_RELIC",
    tint: "text-amber-300",
    frameCls:
      "border-amber-400/32 bg-amber-500/[0.09] shadow-[0_4px_16px_rgba(245,184,65,0.16)]",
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
): string {
  return `${activityLabel(act, lang)} · ${utcHHMM} UTC`;
}

export function CombatLootView({
  language,
  activeProfile,
  playerSnapshot,
  onOpenSettings,
  onNotify,
}: CombatLootViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [subTab, setSubTab] = useState<CombatLootSubTab>("solo");
  const [customizing, setCustomizing] = useState(false);

  const soloLayout = useSectionLayout("combatloot_solo", SOLO_DEFAULT_ORDER);
  const partyLayout = useSectionLayout("combatloot_party", PARTY_DEFAULT_ORDER);

  // ── TAB 1: Individual (Live Personal Farming Session) ─────────────────────
  const [session, setSession] = useState<LiveSessionState>(() =>
    loadLiveSession(),
  );
  const [listenerStatus, setListenerStatus] =
    useState<ListenerStatusPayload | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    saveLiveSession(session);
  }, [session]);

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
      unlistenSession = fn;
    });
    void subscribeListenerStatus((next) => {
      if (active) setListenerStatus(next);
    }).then((fn) => {
      unlistenStatus = fn;
    });

    return () => {
      active = false;
      unlistenSession();
      unlistenStatus();
    };
  }, []);

  useEffect(() => {
    if (session.status !== "active" || !session.startedAt) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [session.status, session.startedAt]);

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
  const [hasCustomTitle, setHasCustomTitle] = useState(false);
  const [contentTitle, setContentTitle] = useState<string>(() =>
    buildDefaultSessionTitle(initialActivity, language, initialUtcHHMM),
  );
  const [timePreset, setTimePreset] = useState<TimePreset>("manual");
  const [manualSinceUtc, setManualSinceUtc] = useState(initialUtcHHMM);
  const [utcPickerOpen, setUtcPickerOpen] = useState(false);
  const [customUtcDraft, setCustomUtcDraft] = useState(initialUtcHHMM);
  const utcPickerRef = useRef<HTMLDivElement>(null);

  const [rawChestLog, setRawChestLog] = useState("");
  const [chestPreview, setChestPreview] = useState<ChestParseResult | null>(
    null,
  );
  const [lootBatches, setLootBatches] = useState<LootSourceBatch[]>([
    { id: "l1", name: isEs ? "Lista 1" : "List 1", raw: "" },
  ]);
  const [deathLosses, setDeathLosses] = useState<DeathLossEntry[]>([]);
  const [resolutions, setResolutions] = useState<ManualResolution[]>([]);
  const [combatMetrics, setCombatMetrics] = useState<
    Record<string, PlayerCombatMetrics>
  >({});
  const [liveCombatLoot, setLiveCombatLoot] =
    useState<CombatLootLiveUpdate | null>(null);

  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);
  const [manualSilverOverride, setManualSilverOverride] = useState<
    number | null
  >(null);
  const [editingSilver, setEditingSilver] = useState(false);

  const [resolvedIcons, setResolvedIcons] = useState<Record<string, string>>(
    {},
  );
  const resolvingRef = useRef<Set<string>>(new Set());

  const [rowFilter, setRowFilter] = useState<RowFilter>("all");
  const [chestModalOpen, setChestModalOpen] = useState(false);
  const [lootModalOpen, setLootModalOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardKey, setWizardKey] = useState(0);
  const [busy, setBusy] = useState(false);

  const [pingHistory, setPingHistory] = useState<PingSplitRecord[]>([]);
  const [pingFilter, setPingFilter] = useState<"all" | ActivityProfile>("all");
  const [viewingPing, setViewingPing] = useState<PingSplitRecord | null>(null);
  const [copiedPingId, setCopiedPingId] = useState<string | null>(null);
  const [copiedCardModal, setCopiedCardModal] = useState(false);

  useEffect(() => {
    if (!hasCustomTitle) {
      setContentTitle(
        buildDefaultSessionTitle(activity, language, sessionUtcHHMM),
      );
    }
  }, [activity, language, sessionUtcHHMM, hasCustomTitle]);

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
    if (!hasCustomTitle) {
      setContentTitle(buildDefaultSessionTitle(activity, language, clean));
    } else if (/·\s*\d{2}:\d{2}\s*UTC$/i.test(contentTitle.trim())) {
      setContentTitle(
        contentTitle.trim().replace(/·\s*\d{2}:\d{2}\s*UTC$/i, `· ${clean} UTC`),
      );
    }
  }

  function handleActivityChange(nextAct: ActivityProfile) {
    setActivity(nextAct);
    if (!hasCustomTitle) {
      setContentTitle(
        buildDefaultSessionTitle(nextAct, language, sessionUtcHHMM),
      );
    }
  }

  function handleTitleInputChange(nextTitle: string) {
    setContentTitle(nextTitle);
    const defaultForCurrent = buildDefaultSessionTitle(
      activity,
      language,
      sessionUtcHHMM,
    );
    const trimmed = nextTitle.trim();
    setHasCustomTitle(trimmed.length > 0 && trimmed !== defaultForCurrent);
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
      unlistenLive = fn;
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
      batches: LootSourceBatch[];
      deaths: DeathLossEntry[];
      manualRes: ManualResolution[];
      filter: ChestTimeFilter;
      liveEvents?: ExternalLootEvent[];
    }) => {
      const hasChest = params.chestRaw.trim().length > 0;
      const filledBatches = params.batches.filter(
        (b) => b.raw.trim().length > 0,
      );
      const liveEvs = params.liveEvents ?? liveLootEvents;
      if (!hasChest && filledBatches.length === 0 && liveEvs.length === 0) {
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
        for (const slot of filledBatches) {
          const parsed = await api.parseExternalLootLog(slot.raw, slot.name);
          parsedBatches.push({
            caller_name: slot.name,
            events: parsed.events,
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
      } catch (err) {
        onNotify(String(err));
      } finally {
        setBusy(false);
      }
    },
    [activeProfile?.members, onNotify, liveLootEvents, isEs],
  );

  useEffect(() => {
    if (!rawChestLog.trim() && liveLootEvents.length === 0) return;
    const timer = setTimeout(() => {
      void recomputeContent({
        chestRaw: rawChestLog,
        batches: lootBatches,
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
      if (chestModalOpen || lootModalOpen || wizardOpen || viewingPing) return;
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
        batches: lootBatches,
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
    lootModalOpen,
    wizardOpen,
    viewingPing,
    lootBatches,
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
          batches: lootBatches,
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
      batches: lootBatches,
      deaths: deathLosses,
      manualRes: resolutions,
      filter: activeTimeFilter,
    });
  }

  async function handleApplyLootModal() {
    setLootModalOpen(false);
    await recomputeContent({
      chestRaw: rawChestLog,
      batches: lootBatches,
      deaths: deathLosses,
      manualRes: resolutions,
      filter: activeTimeFilter,
    });
  }

  function handleLootFileUpload(batchId: string, file: File | null) {
    if (!file) return;
    void file.text().then((content) => {
      const next = lootBatches.map((b) =>
        b.id === batchId ? { ...b, raw: content } : b,
      );
      setLootBatches(next);
    });
  }

  function handleClearContent() {
    const freshHHMM = currentUtcHourHHMM();
    setSessionUtcHHMM(freshHHMM);
    setCustomUtcDraft(freshHHMM);
    setTimePreset("manual");
    setManualSinceUtc(freshHHMM);
    setHasCustomTitle(false);
    setContentTitle(buildDefaultSessionTitle(activity, language, freshHHMM));
    setRawChestLog("");
    setChestPreview(null);
    setLootBatches([{ id: "l1", name: isEs ? "Lista 1" : "List 1", raw: "" }]);
    setDeathLosses([]);
    setResolutions([]);
    setCombatMetrics({});
    setAuditReport(null);
    setManualSilverOverride(null);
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
      batches: lootBatches,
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
      batches: lootBatches,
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

  const estimatedChestSilver = useMemo(() => {
    if (!auditReport) return 0;
    const depositedSum = auditReport.items.reduce(
      (sum, item) => sum + item.quantity_deposited * item.estimated_unit_value,
      0,
    );
    if (depositedSum > 0) return depositedSum;
    return auditReport.items.reduce(
      (sum, item) => sum + item.quantity_looted * item.estimated_unit_value,
      0,
    );
  }, [auditReport]);

  const activeChestSilver =
    manualSilverOverride !== null ? manualSilverOverride : estimatedChestSilver;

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

  async function handleCopyPingText(record: PingSplitRecord, fromModal = false) {
    const ok = await copyToClipboard(record.discord_markdown);
    if (!ok) return;
    onNotify(t.copied);
    if (fromModal) {
      setCopiedCardModal(true);
      setTimeout(() => setCopiedCardModal(false), 1800);
    } else {
      setCopiedPingId(record.id);
      setTimeout(() => {
        setCopiedPingId((curr) => (curr === record.id ? null : curr));
      }, 1800);
    }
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
    onNotify(isEs ? "Ping eliminado." : "Ping deleted.");
  }

  const soloCardTitles: Record<string, string> = {
    overview: t.homeLiveSessionTitle,
    chests: t.homeChestsTitle,
    bags: t.homeLootBagsTitle,
    loot: isEs ? "Recogido y botín" : "Pickups & top drops",
  };

  const partyCardTitles: Record<string, string> = {
    session: isEs ? "Sesión y cofre" : "Session & chest",
    roster: isEs ? "Resumen por jugador" : "Player summary",
    split: t.splitLootBtn,
    history: isEs ? "Historial de Pings" : "Ping History",
  };

  // ── SOLO TAB CARD RENDERERS ───────────────────────────────────────────────

  function renderSoloOverviewCard() {
    const tint = soloLayout.getTint("overview");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
              {t.homeLiveSessionTitle}
            </h3>

            {needsPermission && onOpenSettings ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#F87171]/35 bg-[#F87171]/12 px-2.5 py-0.5 text-[12px] font-medium text-[#FCA5A5] transition-colors hover:bg-[#F87171]/20"
              >
                <span className="h-2 w-2 rounded-full bg-[#F87171]" />
                <span>{t.homePermNeeded}</span>
              </button>
            ) : (
              <span
                className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-0.5 text-[12px] font-medium ${
                  isSessionActive
                    ? "border-emerald-400/30 bg-emerald-400/12 text-[#6EE7B7]"
                    : needsPermission
                      ? "border-[#F87171]/35 bg-[#F87171]/12 text-[#FCA5A5]"
                      : "border-white/[0.1] bg-white/[0.04] text-zinc-200"
                }`}
              >
                <span className="relative flex h-2 w-2">
                  {!isListenerDisabled && !needsPermission && (
                    <span
                      className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-65 ${
                        isSessionActive ? "bg-emerald-400" : "bg-[#E2B866]"
                      }`}
                    />
                  )}
                  <span
                    className={`relative inline-flex h-2 w-2 rounded-full ${
                      isSessionActive
                        ? "bg-emerald-400"
                        : needsPermission
                          ? "bg-[#F87171]"
                          : isListenerDisabled
                            ? "bg-zinc-400"
                            : "bg-[#E2B866]"
                    }`}
                  />
                </span>
                <span>
                  {isSessionActive
                    ? t.homeInMatch
                    : needsPermission
                      ? t.homePermNeeded
                      : isListenerDisabled
                        ? t.homeDetectionPaused
                        : t.homeWaitingAlbion}
                </span>
              </span>
            )}

            {session.zoneName && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/[0.04] px-2.5 py-0.5 text-[12px] font-medium text-zinc-200">
                <MapPin className="h-3.5 w-3.5 text-[#E2B866]" />
                <span className="max-w-[220px] truncate">{session.zoneName}</span>
              </span>
            )}
          </div>

          {sessionHasData && (
            <button
              type="button"
              onClick={() => void handleResetSoloSession()}
              className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t.homeResetSession}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 divide-y divide-white/[0.07] border-t border-white/[0.07] lg:grid-cols-12 lg:divide-y-0 lg:divide-x">
          {/* Primary Hero Metric 1: Session Time */}
          <div className="flex flex-col justify-center px-6 py-5 lg:col-span-4">
            <div className="text-[12px] font-medium text-zinc-400">
              {t.homeSessionTime}
            </div>
            <div className="tabular-nums mt-2 text-3xl font-bold leading-none tracking-tight text-zinc-50 sm:text-4xl">
              {formatDurationHms(effectiveElapsedMs)}
            </div>
          </div>

          {/* Primary Hero Metric 2: Estimated Silver */}
          <div
            className="relative flex flex-col justify-center px-6 py-5 lg:col-span-5"
            style={{
              background:
                "radial-gradient(ellipse 75% 80% at 18% 50%, rgba(226, 184, 102, 0.085), transparent 74%)",
            }}
          >
            <div className="text-[12px] font-medium text-zinc-400">
              {t.homeSessionSilver}
            </div>
            <div className="mt-2 flex items-baseline gap-2.5">
              <span
                title={formatSilver(session.estimatedSilver, language)}
                className="tabular-nums text-3xl font-bold leading-none tracking-tight text-[#E2B866] sm:text-4xl"
              >
                {session.estimatedSilver >= 1_000_000
                  ? formatCompactSilver(session.estimatedSilver, language)
                  : formatSilver(session.estimatedSilver, language)}
              </span>
              <span className="text-[13px] font-medium text-zinc-400">
                {isEs ? "plata" : "silver"}
              </span>
            </div>
          </div>

          {/* Subordinate Secondary Metrics: Silver/h & Dungeons */}
          <div className="grid grid-cols-2 divide-x divide-white/[0.07] bg-white/[0.015] lg:col-span-3 lg:grid-cols-1 lg:divide-x-0 lg:divide-y">
            <div className="flex items-center justify-between gap-2 px-5 py-3.5">
              <span className="text-[12px] font-medium text-zinc-400">
                {isEs ? "Plata/h" : "Silver/h"}
              </span>
              <span className="tabular-nums text-[19px] font-semibold tracking-tight text-[#F0CE86]">
                {silverPerHour > 0
                  ? `${formatCompactSilver(silverPerHour, language)}/h`
                  : "0/h"}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 px-5 py-3.5">
              <span className="text-[12px] font-medium text-zinc-400">
                {isEs ? "Mazmorras" : "Dungeons"}
              </span>
              <span className="tabular-nums text-[19px] font-semibold tracking-tight text-zinc-100">
                {session.dungeonsCompleted}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderSoloChestsCard() {
    const tint = soloLayout.getTint("chests");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
              {t.homeChestsTitle}
            </h3>
            <span className="tabular-nums rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[12px] font-semibold text-zinc-200">
              {totalChests}
            </span>
          </div>

          {totalChests > 0 && (
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08] sm:w-56">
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

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CHEST_RARITIES.map((rarity) => {
            const count = session.chests[rarity.key];
            const sharePct =
              totalChests > 0 ? Math.round((count / totalChests) * 100) : 0;
            const label = isEs ? rarity.labelEs : rarity.labelEn;
            const raritySub = isEs ? rarity.rarityEs : rarity.rarityEn;

            return (
              <div
                key={rarity.key}
                className={`relative overflow-hidden rounded-xl border p-3.5 transition-colors ${
                  count > 0
                    ? rarity.tileActiveCls
                    : "border-white/[0.08] bg-white/[0.02] hover:border-white/[0.14]"
                }`}
              >
                <div className="flex items-center gap-3.5">
                  <ChestIcon rarity={rarity.key} size={48} alt={label} />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`truncate text-[13.5px] font-semibold leading-tight ${rarity.textCls}`}
                      >
                        {label}
                      </span>
                      {totalChests > 0 && count > 0 && (
                        <span
                          className={`tabular-nums shrink-0 rounded border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${rarity.badgeCls}`}
                        >
                          {sharePct}%
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-400">
                      {raritySub}
                    </div>
                    <div
                      className={`tabular-nums mt-1.5 text-2xl font-bold leading-none tracking-tight ${
                        count > 0 ? "text-zinc-50" : "text-zinc-400"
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
      </div>
    );
  }

  function renderSoloBagsCard() {
    const tint = soloLayout.getTint("bags");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative px-5 py-4">
        <div className="mb-3.5 flex items-center gap-2.5">
          {tint !== "neutral" && (
            <span
              className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
            />
          )}
          <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
            {t.homeLootBagsTitle}
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* Bags & Total Items */}
          <div className="grid grid-cols-2 divide-x divide-white/[0.07] rounded-xl border border-white/[0.08] bg-white/[0.02] lg:col-span-4">
            <div className="flex flex-col justify-center px-4 py-3">
              <div className="text-[12px] font-medium text-zinc-400">
                {t.homeBagsOpened}
              </div>
              <div className="tabular-nums mt-1 text-2xl font-bold leading-none tracking-tight text-zinc-50">
                {session.lootBags.bagsOpened}
              </div>
            </div>

            <div className="flex flex-col justify-center px-4 py-3">
              <div className="text-[12px] font-medium text-zinc-400">
                {t.homeBagItems}
              </div>
              <div className="tabular-nums mt-1 text-2xl font-bold leading-none tracking-tight text-zinc-50">
                {session.lootBags.itemsCount}
              </div>
            </div>
          </div>

          {/* Enlarged Rune / Soul / Relic Counters */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-8">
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
                  className="flex items-center gap-3.5 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 transition-colors hover:border-white/[0.15]"
                >
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${entry.frameCls}`}
                  >
                    <AlbionItemIcon
                      itemId={entry.itemId}
                      size={40}
                      alt={label}
                      className="!border-0 !bg-transparent"
                    />
                  </div>
                  <div className="min-w-0">
                    <div
                      className={`truncate text-[12px] font-semibold ${entry.tint}`}
                    >
                      {label}
                    </div>
                    <div
                      className={`tabular-nums mt-1 text-2xl font-bold leading-none tracking-tight ${
                        value > 0 ? "text-zinc-50" : "text-zinc-400"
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
      </div>
    );
  }

  function renderSoloLootCard() {
    const tint = soloLayout.getTint("loot");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative divide-y divide-white/[0.07]">
        {/* Recent Pickups Strip */}
        <div className="px-5 py-4">
          <div className="flex items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
              {t.homeRecentPickupsTitle}
            </h3>
            {session.recentPickups.length > 0 && (
              <span className="tabular-nums text-[12px] font-medium text-zinc-400">
                {session.recentPickups.length}
              </span>
            )}
          </div>

          {session.recentPickups.length === 0 ? (
            <p className="mt-2 text-[13px] text-zinc-400">
              {isEs ? "Sin objetos recogidos aún." : "No pickups yet."}
            </p>
          ) : (
            <div className="mt-3 flex gap-2.5 overflow-x-auto pb-1">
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
                    className="flex w-[204px] shrink-0 items-center gap-2.5 rounded-xl border border-white/[0.09] bg-white/[0.03] p-2.5 transition-colors hover:border-white/[0.18]"
                  >
                    <div className="relative shrink-0">
                      <AlbionItemIcon
                        itemId={item.itemId}
                        quality={item.quality}
                        size={40}
                        alt={itemName}
                      />
                      <span className="tabular-nums absolute -right-1.5 -bottom-1.5 rounded border border-white/[0.18] bg-[#111115] px-1 py-0.5 text-[10px] font-bold leading-none text-zinc-50">
                        ×{item.quantity}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        title={itemName}
                        className="truncate text-[13px] font-semibold text-zinc-50"
                      >
                        {itemName}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="text-[11.5px] text-zinc-400">
                          {sourceLabel}
                        </span>
                        {item.estimatedSilver > 0 && (
                          <span className="tabular-nums text-[12.5px] font-bold text-[#E2B866]">
                            {formatCompactSilver(item.estimatedSilver, language)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Highlighted / Top Drops */}
        <div className="px-5 py-4">
          <div className="flex items-center gap-2.5">
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
              {t.homeHighlightedLootTitle}
            </h3>
            {session.highlightedLoot.length > 0 && (
              <span className="tabular-nums text-[12px] font-medium text-zinc-400">
                {session.highlightedLoot.length}
              </span>
            )}
          </div>

          {session.highlightedLoot.length === 0 ? (
            <p className="mt-2 text-[13px] text-zinc-400">
              {t.homeHighlightedLootEmpty}
            </p>
          ) : (
            <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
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
                    className="flex w-[216px] shrink-0 items-center gap-3 rounded-xl border border-white/[0.09] bg-white/[0.03] p-2.5 transition-colors hover:border-[#E2B866]/35"
                  >
                    <div className="relative shrink-0">
                      <AlbionItemIcon
                        itemId={item.itemId}
                        quality={item.quality}
                        size={46}
                        alt={itemName}
                      />
                      {item.quantity > 1 && (
                        <span className="tabular-nums absolute -right-1.5 -bottom-1.5 rounded border border-white/[0.18] bg-[#111115] px-1 py-0.5 text-[10px] font-bold leading-none text-zinc-50">
                          ×{item.quantity}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        title={itemName}
                        className="truncate text-[13px] font-semibold text-zinc-50"
                      >
                        {itemName}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="tabular-nums text-[13.5px] font-bold text-[#E2B866]">
                          {formatCompactSilver(item.estimatedSilver, language)}
                        </span>
                        <span className="text-[11.5px] text-zinc-400">
                          {sourceLabel}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── PARTY TAB CARD RENDERERS ──────────────────────────────────────────────

  function renderPartySessionCard() {
    return (
      <div className="relative">
        {/* Top Controls: Activity + UTC Picker + Title + Primary Paste Chest */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activity}
              onChange={(e) =>
                handleActivityChange(e.target.value as ActivityProfile)
              }
              className="wl-input rounded-lg px-3 py-1.5 text-[13px] font-semibold text-[#E2B866]"
            >
              {ACTIVITIES.map((act) => (
                <option key={act} value={act}>
                  {activityLabel(act, language)}
                </option>
              ))}
            </select>

            {/* UTC Hour Picker */}
            <div ref={utcPickerRef} className="relative">
              <div className="inline-flex items-center overflow-hidden rounded-lg border border-white/[0.12] bg-[#111116]/85">
                <button
                  type="button"
                  onClick={() =>
                    applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, -1))
                  }
                  title="-1h UTC"
                  aria-label="-1h UTC"
                  className="px-2 py-1.5 text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-50"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCustomUtcDraft(sessionUtcHHMM);
                    setUtcPickerOpen((o) => !o);
                  }}
                  className="tabular-nums inline-flex items-center gap-1.5 border-x border-white/[0.09] px-2.5 py-1.5 text-[12.5px] font-semibold text-zinc-50 transition-colors hover:bg-white/[0.05]"
                >
                  <Clock className="h-3.5 w-3.5 text-[#E2B866]" />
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
                  className="px-2 py-1.5 text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-50"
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
                      className="rounded-md border border-[#E2B866]/35 bg-[#E2B866]/14 px-2 py-0.5 text-[11.5px] font-semibold text-[#F0CE86] transition-colors hover:bg-[#E2B866]/24"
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
              value={contentTitle}
              onChange={(e) => handleTitleInputChange(e.target.value)}
              placeholder={isEs ? "Nombre del contenido" : "Content title"}
              className="wl-input w-48 rounded-lg px-3 py-1.5 text-[13.5px] font-semibold text-zinc-50 sm:w-56"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Sole Primary Action on Grupo Tab: Paste Chest (Ctrl+V) */}
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-white/[0.16] bg-zinc-50 text-[#08080A] shadow-sm">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleQuickPasteChest()}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 text-[13px] font-semibold transition-colors hover:bg-white active:scale-[0.98]"
              >
                <ClipboardPaste className="h-4 w-4" />
                <span>{t.pasteChestBtn}</span>
                <kbd className="hidden rounded bg-black/10 px-1.5 py-0.5 text-[10.5px] font-bold sm:inline-block">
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
                className="border-l border-black/12 px-2.5 py-1.5 text-[#08080A]/80 transition-colors hover:bg-black/10 hover:text-[#08080A]"
              >
                <Clock className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setLootModalOpen(true)}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
            >
              <Upload className="h-3.5 w-3.5 text-[#E2B866]" />
              <span>{t.importLootBtn}</span>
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

        {/* Hairline Metrics Strip */}
        <div className="grid grid-cols-1 divide-y divide-white/[0.07] border-t border-white/[0.07] sm:grid-cols-12 sm:divide-y-0 sm:divide-x">
          <div
            className="px-5 py-4 sm:col-span-5"
            style={{
              background:
                "radial-gradient(ellipse 75% 80% at 15% 50%, rgba(226, 184, 102, 0.08), transparent 74%)",
            }}
          >
            <div className="text-[12px] font-medium text-zinc-400">
              {t.accumulatedSilver}
            </div>
            {editingSilver ? (
              <div className="mt-1.5 flex items-center gap-1.5">
                <SilverInput
                  value={activeChestSilver}
                  onChange={(next) => setManualSilverOverride(next)}
                  language={language}
                  autoFocus
                  onBlur={() => setEditingSilver(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === "Escape") {
                      setEditingSilver(false);
                    }
                  }}
                  className="wl-input tabular-nums w-full rounded-lg px-2.5 py-1 text-[18px] font-bold text-[#E2B866]"
                  ariaLabel={t.accumulatedSilver}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setEditingSilver(true)}
                title={isEs ? "Pulsa para editar el total" : "Click to edit total"}
                className="tabular-nums mt-1.5 block w-full truncate text-left text-[28px] font-bold leading-none tracking-tight text-[#E2B866] transition-opacity hover:opacity-85 sm:text-[32px]"
              >
                {formatSilver(activeChestSilver, language)}
                <span className="ml-1.5 text-[12.5px] font-medium text-zinc-400">
                  {isEs ? "plata" : "silver"}
                </span>
              </button>
            )}
          </div>

          <div className="px-5 py-4 sm:col-span-4">
            <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-zinc-400">
              <span>{t.participantsLabel}</span>
              {isOverCap ? (
                <span className="tabular-nums text-[11.5px] font-semibold text-amber-300">
                  +{partyCount - partyCap} {isEs ? "extra" : "over"}
                </span>
              ) : isAtCap ? (
                <span className="text-[11.5px] font-semibold text-[#34D399]">
                  {isEs ? "Completo" : "Full"}
                </span>
              ) : partyCap === null ? (
                <span className="text-[11.5px] text-zinc-400">
                  {isEs ? "Abierto" : "Open"}
                </span>
              ) : null}
            </div>
            <div className="tabular-nums mt-1.5 flex items-baseline gap-1.5 leading-none">
              <span
                className={`text-[28px] font-bold tracking-tight ${
                  isOverCap
                    ? "text-amber-300"
                    : isAtCap
                      ? "text-[#34D399]"
                      : "text-zinc-50"
                }`}
              >
                {partyCount}
              </span>
              {partyCap !== null && (
                <span className="text-[15px] font-medium text-zinc-400">
                  / {partyCap}
                </span>
              )}
              {chestPreview && (
                <span className="ml-1 truncate text-[12px] font-medium text-zinc-300">
                  · +{chestPreview.total_deposits}{" "}
                  {isEs ? "en cofre" : "in chest"}
                </span>
              )}
            </div>
            {partyCap !== null && partyCount > 0 && (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className={`wl-bar-smooth h-full rounded-full ${
                    isOverCap
                      ? "bg-amber-400"
                      : isAtCap
                        ? "bg-[#34D399]"
                        : "bg-[#E2B866]"
                  }`}
                  style={{ width: `${partyFillPct}%` }}
                />
              </div>
            )}
          </div>

          <div
            className={`px-5 py-4 transition-colors sm:col-span-3 ${
              missingPlayersAlert.length > 0 ? "bg-[#F87171]/[0.07]" : ""
            }`}
          >
            <div className="text-[12px] font-medium text-zinc-400">
              {t.missingLabel}
            </div>
            <div className="tabular-nums mt-1.5 flex items-baseline gap-2 leading-none">
              {missingPlayersAlert.length > 0 ? (
                <>
                  <span className="text-[28px] font-bold tracking-tight text-[#F87171]">
                    {missingPlayersAlert.length}
                  </span>
                  <span className="truncate text-[12px] font-medium text-[#FCA5A5]">
                    {isEs
                      ? missingPlayersAlert.length === 1
                        ? "pendiente"
                        : "pendientes"
                      : "pending"}
                  </span>
                </>
              ) : (
                <span className="text-[24px] font-bold tracking-tight text-[#34D399]">
                  {playerRows.length > 0
                    ? isEs
                      ? "Al día"
                      : "All clear"
                    : "—"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* UTC Filter Strip */}
        {filterSummary && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] px-5 py-2 text-[12px] text-zinc-300">
            <div className="inline-flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 text-[#E2B866]" />
              <span className="tabular-nums">
                {isEs ? "Ventana UTC:" : "UTC window:"}{" "}
                <strong className="text-zinc-50">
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
                <span className="tabular-nums text-[12px] font-medium text-[#34D399]">
                  · {filterSummary.discarded_entries}{" "}
                  {isEs ? "anteriores ignorados" : "older ignored"}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setChestModalOpen(true)}
              className="text-[12px] font-medium text-zinc-200 underline decoration-white/25 underline-offset-4 hover:text-zinc-50"
            >
              {isEs ? "Cambiar ventana" : "Change window"}
            </button>
          </div>
        )}
      </div>
    );
  }

  function renderPartyRosterCard() {
    const tint = partyLayout.getTint("roster");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold text-zinc-50">
              {isEs ? "Resumen por jugador" : "Player summary"}
            </h3>
            {liveCombatLoot?.connected && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/30 bg-emerald-400/12 px-2 py-0.5 text-[11.5px] font-semibold text-[#6EE7B7]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span>{isEs ? "En vivo" : "Live"}</span>
              </span>
            )}
          </div>

          {playerRows.length > 0 && (
            <div className="flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#0B0B0F]/80 p-0.5">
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
                        ? "bg-[#F87171] text-[#08080A]"
                        : "bg-zinc-50 text-[#08080A]"
                      : "text-zinc-300 hover:text-zinc-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Suspicious Withdrawals Alert inside roster card */}
        {auditReport && auditReport.suspicious_withdrawals.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#F87171]/30 bg-[#F87171]/10 px-5 py-2.5 text-[12.5px] text-[#FCA5A5]">
            <div className="flex items-center gap-2 font-semibold text-[#F87171]">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{t.suspiciousWithdrawalsTitle}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {auditReport.suspicious_withdrawals.map((w, idx) => (
                <span
                  key={`${w.player_name}-${w.item_name}-${idx}`}
                  className="tabular-nums rounded-md border border-[#F87171]/35 bg-[#08080C]/85 px-2 py-0.5 text-[12px] text-zinc-50"
                >
                  <strong className="text-[#FCA5A5]">{w.player_name}</strong> ·{" "}
                  {w.item_name}
                  {w.enchantment > 0 ? ` .${w.enchantment}` : ""} (-
                  {w.net_withdrawn})
                </span>
              ))}
            </div>
          </div>
        )}

        {playerRows.length === 0 ? (
          <InlineEmptyState
            message={
              isEs
                ? "Pega un cofre (Ctrl+V) o importa loot para empezar."
                : "Paste a chest (Ctrl+V) or import loot to start."
            }
          />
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
                          ? "bg-[#F87171]/[0.07] hover:bg-[#F87171]/[0.11]"
                          : "hover:bg-white/[0.025]"
                      }`}
                    >
                      <td
                        className={`py-3 pr-3 pl-5 ${
                          row.hasIssue
                            ? "border-l-[3px] border-l-[#F87171]"
                            : "border-l-[3px] border-l-transparent"
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <AlbionItemIcon
                            itemId={row.weaponId}
                            size={36}
                            alt={row.playerName}
                          />
                          <div className="min-w-0">
                            <div
                              className={`truncate text-[13.5px] font-semibold ${
                                row.hasIssue ? "text-[#FCA5A5]" : "text-zinc-50"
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
                                  <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                                    <Flame className="h-3 w-3 text-[#F87171]" />
                                    {formatCompactStat(row.damage)}
                                  </span>
                                </div>
                                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full bg-gradient-to-r from-amber-500 to-rose-400"
                                    style={{ width: `${dmgPct}%` }}
                                  />
                                </div>
                              </div>
                            )}
                            {row.healing > 0 && (
                              <div>
                                <div className="tabular-nums flex items-center justify-between text-[12px]">
                                  <span className="inline-flex items-center gap-1 text-[#6EE7B7]">
                                    <Heart className="h-3 w-3 text-[#34D399]" />
                                    {formatCompactStat(row.healing)}
                                  </span>
                                </div>
                                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300"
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
                          <div className="flex max-w-[260px] flex-wrap gap-1.5">
                            {row.lootedItems.map((item) => (
                              <div
                                key={`loot-${item.item_key}-${item.player_name}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#14141A] py-0.5 pr-2 pl-1 text-[12px]"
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
                          <div className="flex max-w-[260px] flex-wrap gap-1.5">
                            {row.depositedItems.map((item) => (
                              <div
                                key={`dep-${item.item_key}-${item.player_name}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#34D399]/30 bg-[#34D399]/[0.09] py-0.5 pr-2 pl-1 text-[12px]"
                              >
                                <AlbionItemIcon
                                  itemId={resolveIconForItem(item)}
                                  size={22}
                                  alt={item.item_name}
                                />
                                <span className="max-w-[140px] truncate font-medium text-zinc-50">
                                  {item.item_name}
                                </span>
                                <span className="tabular-nums text-[11.5px] font-semibold text-[#6EE7B7]">
                                  ×{item.quantity_deposited}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="py-3 pr-5 pl-3">
                        {!row.hasIssue ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-[#34D399]/30 bg-[#34D399]/10 px-2 py-1 text-[12px] font-semibold text-[#6EE7B7]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>{t.allClearLabel}</span>
                          </span>
                        ) : (
                          <div className="space-y-1.5">
                            {row.missingItems.map((item) => (
                              <div
                                key={`miss-${item.item_key}-${item.player_name}`}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[#F87171]/40 bg-[#F87171]/14 py-1 pr-2 pl-1.5"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <AlbionItemIcon
                                    itemId={resolveIconForItem(item)}
                                    size={24}
                                    alt={item.item_name}
                                  />
                                  <div className="min-w-0">
                                    <div className="truncate text-[12.5px] font-semibold text-zinc-50">
                                      {item.item_name}
                                      {item.enchantment > 0
                                        ? ` .${item.enchantment}`
                                        : ""}
                                    </div>
                                    <div className="tabular-nums text-[11.5px] font-semibold text-[#FCA5A5]">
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
                                    className="rounded-md border border-[#34D399]/35 bg-[#34D399]/15 p-1 text-[#6EE7B7] transition-colors hover:bg-[#34D399]/25"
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
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#F87171]/40 bg-[#F87171]/14 px-2.5 py-1 text-[12px] font-semibold text-[#FCA5A5]"
                              >
                                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[#F87171]" />
                                <span className="tabular-nums">
                                  {isEs ? "Retiró" : "Withdrew"} ×
                                  {w.net_withdrawn} {w.item_name}
                                  {w.enchantment > 0 ? ` .${w.enchantment}` : ""}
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

  function renderPartySplitCard() {
    const tint = partyLayout.getTint("split");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <h3 className="text-[15px] font-semibold text-zinc-50">
              {t.splitLootBtn}
            </h3>
            {activeChestSilver > 0 && (
              <span className="tabular-nums text-[13px] font-semibold text-[#E2B866]">
                · {formatSilver(activeChestSilver, language)} silver
              </span>
            )}
          </div>
          {missingPlayersAlert.length > 0 && (
            <p className="mt-0.5 text-[12.5px] text-[#FCA5A5]">
              {isEs
                ? `${missingPlayersAlert.length} jugador(es) con devoluciones pendientes.`
                : `${missingPlayersAlert.length} player(s) have pending returns.`}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={openSplitWizard}
          className="inline-flex items-center gap-2 rounded-lg border border-[#E2B866]/40 bg-[#E2B866]/14 px-4 py-2 text-[13.5px] font-semibold text-[#F5D08A] transition-colors hover:bg-[#E2B866]/22 active:scale-[0.98]"
        >
          <Coins className="h-4 w-4" />
          <span>{t.splitLootBtn}</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    );
  }

  function renderPartyHistoryCard() {
    const tint = partyLayout.getTint("history");
    const tintPreset = getCardTintPreset(tint);

    return (
      <div className="relative">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            {tint !== "neutral" && (
              <span
                className={`h-4 w-[2.5px] shrink-0 rounded-full ${tintPreset.barClass}`}
              />
            )}
            <History className="h-4 w-4 text-[#E2B866]" />
            <h3 className="text-[15px] font-semibold text-zinc-50">
              {isEs ? "Historial de Pings" : "Ping History"}
            </h3>
            <span className="tabular-nums text-[12px] font-medium text-zinc-300">
              {filteredPings.length}{" "}
              {filteredPings.length === 1 ? "ping" : "pings"} ·{" "}
              <span className="text-[#E2B866]">
                {formatCompactSilver(totalFilteredPingSilver, language)} silver
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setPingFilter("all")}
              className={`rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                pingFilter === "all"
                  ? "bg-zinc-50 text-[#08080A]"
                  : "border border-white/[0.1] bg-white/[0.04] text-zinc-300 hover:text-zinc-50"
              }`}
            >
              {isEs ? "Todos" : "All"}
            </button>
            {ACTIVITIES.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => setPingFilter(act)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                  pingFilter === act
                    ? "bg-zinc-50 text-[#08080A]"
                    : "border border-white/[0.1] bg-white/[0.04] text-zinc-300 hover:text-zinc-50"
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
                  ? "Sin pings para este tipo de contenido."
                  : "No pings for this activity type."
            }
          />
        ) : (
          <div className="divide-y divide-white/[0.07]">
            {filteredPings.map((ping) => {
              const pingOverCap =
                ping.party_cap !== null &&
                ping.participants_count > ping.party_cap;
              const pingAtCap =
                ping.party_cap !== null &&
                ping.participants_count === ping.party_cap;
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
                  className="flex flex-col gap-3 px-5 py-3 transition-colors hover:bg-white/[0.025] lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="shrink-0 rounded border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 text-[11px] font-semibold text-zinc-200">
                        {activityLabel(ping.activity_type, language)}
                      </span>
                      <span className="truncate text-[14px] font-semibold text-zinc-50">
                        {ping.title}
                      </span>
                      <span className="tabular-nums shrink-0 text-[12px] text-zinc-400">
                        {ping.utc_stamp}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-zinc-300">
                      {extraParts.length > 0 ? (
                        <span className="tabular-nums">
                          {extraParts.join(" · ")}
                        </span>
                      ) : (
                        <span className="text-zinc-400">
                          {isEs ? "Reparto directo" : "Direct split"}
                        </span>
                      )}
                      {ping.bank_repair_silver > 0 && (
                        <span className="tabular-nums text-zinc-400">
                          · −{formatCompactSilver(ping.bank_repair_silver, language)}{" "}
                          {isEs ? "reparación" : "repair"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 sm:justify-end sm:gap-5">
                    <div className="flex items-center gap-5">
                      <div className="min-w-[58px]">
                        <div className="text-[11px] font-medium text-zinc-400">
                          {isEs ? "Grupo" : "Party"}
                        </div>
                        <div
                          className={`tabular-nums mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold ${
                            pingOverCap
                              ? "text-amber-300"
                              : pingAtCap
                                ? "text-[#34D399]"
                                : "text-zinc-50"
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

                      <div className="min-w-[96px] text-right">
                        <div className="text-[11px] font-medium text-zinc-400">
                          {isEs ? "Cofre neto" : "Net chest"}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[13px] font-semibold text-zinc-50">
                          {formatSilver(ping.net_chest_silver, language)}
                        </div>
                      </div>

                      <div className="min-w-[104px] text-right">
                        <div className="text-[11px] font-medium text-zinc-400">
                          {isEs ? "Por persona" : "Per person"}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[15.5px] font-bold text-[#E2B866]">
                          {formatSilver(ping.per_person_silver, language)}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCopiedCardModal(false);
                          setViewingPing(ping);
                        }}
                        title={isEs ? "Ver tarjeta" : "View card"}
                        aria-label={isEs ? "Ver tarjeta" : "View card"}
                        className="rounded-lg border border-white/[0.11] bg-[#16161C] p-1.5 text-zinc-200 transition-colors hover:border-[#E2B866]/40 hover:text-[#E2B866]"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyPingText(ping)}
                        title={t.copyTextBtn}
                        aria-label={t.copyTextBtn}
                        className={`rounded-lg border p-1.5 transition-colors ${
                          copiedPingId === ping.id
                            ? "border-[#34D399]/40 bg-[#34D399]/15 text-[#6EE7B7]"
                            : "border-white/[0.11] bg-[#16161C] text-zinc-200 hover:border-white/[0.22] hover:text-zinc-50"
                        }`}
                      >
                        {copiedPingId === ping.id ? (
                          <Check className="h-4 w-4" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeletePing(ping.id)}
                        title={isEs ? "Eliminar" : "Delete"}
                        aria-label={isEs ? "Eliminar" : "Delete"}
                        className="rounded-lg border border-white/[0.11] bg-[#16161C] p-1.5 text-zinc-300 transition-colors hover:border-[#F87171]/40 hover:bg-[#F87171]/12 hover:text-[#F87171]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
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

  const activeLayout = subTab === "solo" ? soloLayout : partyLayout;

  return (
    <div className="space-y-4 pb-6">
      <PageHeader
        title={t.navCombatLoot}
        actions={
          <CustomizeToggleButton
            active={customizing}
            language={language}
            onToggle={() => setCustomizing((v) => !v)}
          />
        }
      />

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
      />

      {customizing && (
        <CustomizeBanner
          language={language}
          canReset={activeLayout.isCustomized}
          onReset={activeLayout.reset}
          onDone={() => setCustomizing(false)}
        />
      )}

      {subTab === "solo" ? (
        <div className="space-y-4">
          {soloLayout.order.map((cardId, idx) => (
            <CustomizableCard
              key={cardId}
              cardId={cardId}
              title={soloCardTitles[cardId] ?? cardId}
              tint={soloLayout.getTint(cardId)}
              customizing={customizing}
              index={idx}
              total={soloLayout.order.length}
              language={language}
              isDragging={soloLayout.draggingId === cardId}
              isDragOver={soloLayout.dragOverId === cardId}
              onMoveUp={() => soloLayout.moveUp(cardId)}
              onMoveDown={() => soloLayout.moveDown(cardId)}
              onChangeTint={(tint) => soloLayout.setTint(cardId, tint)}
              onDragStart={soloLayout.handleDragStart}
              onDragOver={soloLayout.handleDragOver}
              onDrop={soloLayout.handleDrop}
              onDragEnd={soloLayout.handleDragEnd}
              className="overflow-hidden"
            >
              {cardId === "overview" && renderSoloOverviewCard()}
              {cardId === "chests" && renderSoloChestsCard()}
              {cardId === "bags" && renderSoloBagsCard()}
              {cardId === "loot" && renderSoloLootCard()}
            </CustomizableCard>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {partyLayout.order.map((cardId, idx) => (
            <CustomizableCard
              key={cardId}
              cardId={cardId}
              title={partyCardTitles[cardId] ?? cardId}
              tint={partyLayout.getTint(cardId)}
              customizing={customizing}
              index={idx}
              total={partyLayout.order.length}
              language={language}
              isDragging={partyLayout.draggingId === cardId}
              isDragOver={partyLayout.dragOverId === cardId}
              onMoveUp={() => partyLayout.moveUp(cardId)}
              onMoveDown={() => partyLayout.moveDown(cardId)}
              onChangeTint={(tint) => partyLayout.setTint(cardId, tint)}
              onDragStart={partyLayout.handleDragStart}
              onDragOver={partyLayout.handleDragOver}
              onDrop={partyLayout.handleDrop}
              onDragEnd={partyLayout.handleDragEnd}
              className={
                cardId === "session" ? "relative z-20" : "overflow-hidden"
              }
            >
              {cardId === "session" && renderPartySessionCard()}
              {cardId === "roster" && renderPartyRosterCard()}
              {cardId === "split" && renderPartySplitCard()}
              {cardId === "history" && renderPartyHistoryCard()}
            </CustomizableCard>
          ))}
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
            <div className="flex items-center justify-between border-b border-white/[0.09] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <ClipboardPaste className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14.5px] font-semibold text-zinc-50">
                  {t.pasteChestBtn} (Ctrl+V)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setChestModalOpen(false)}
                className="rounded-lg p-1 text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.03] p-2.5">
                <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-200">
                  <Clock className="h-3.5 w-3.5 text-[#E2B866]" />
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

      {/* Import Loot Modal */}
      {lootModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div className="wl-modal-surface wl-animate-card w-full max-w-[600px] overflow-hidden rounded-xl">
            <div className="flex items-center justify-between border-b border-white/[0.09] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Upload className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14.5px] font-semibold text-zinc-50">
                  {t.importLootBtn}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLootModalOpen(false)}
                className="rounded-lg p-1 text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[70vh] space-y-3 overflow-y-auto p-5">
              {lootBatches.map((batch, idx) => (
                <div
                  key={batch.id}
                  className="space-y-2.5 rounded-lg border border-white/[0.1] bg-white/[0.03] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      value={batch.name}
                      onChange={(e) =>
                        setLootBatches((prev) =>
                          prev.map((b) =>
                            b.id === batch.id
                              ? { ...b, name: e.target.value }
                              : b,
                          ),
                        )
                      }
                      className="wl-input w-40 rounded-lg px-2.5 py-1.5 text-[12.5px]"
                    />
                    <div className="flex items-center gap-2">
                      <label className="wl-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]">
                        <Upload className="h-3.5 w-3.5" />
                        <span>{isEs ? "Subir archivo" : "Upload file"}</span>
                        <input
                          type="file"
                          accept=".csv,.txt,.tsv"
                          className="hidden"
                          onChange={(e) =>
                            handleLootFileUpload(
                              batch.id,
                              e.target.files?.[0] ?? null,
                            )
                          }
                        />
                      </label>
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setLootBatches((prev) =>
                              prev.filter((b) => b.id !== batch.id),
                            )
                          }
                          className="p-1 text-zinc-300 hover:text-[#F87171]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    value={batch.raw}
                    onChange={(e) =>
                      setLootBatches((prev) =>
                        prev.map((b) =>
                          b.id === batch.id ? { ...b, raw: e.target.value } : b,
                        ),
                      )
                    }
                    rows={4}
                    placeholder={
                      isEs
                        ? "Pega aquí la lista de objetos looteados o sube un archivo..."
                        : "Paste looted items list here or upload a file..."
                    }
                    className="wl-input code-mono w-full resize-y rounded-lg p-3 text-[12px]"
                  />
                </div>
              ))}

              <button
                type="button"
                onClick={() =>
                  setLootBatches((prev) => [
                    ...prev,
                    {
                      id: `l-${Date.now()}`,
                      name: `${isEs ? "Lista" : "List"} ${prev.length + 1}`,
                      raw: "",
                    },
                  ])
                }
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.addCaller}</span>
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.09] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setLootModalOpen(false)}
                className="wl-btn-secondary rounded-lg px-4 py-2 text-[13px]"
              >
                {isEs ? "Cancelar" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => void handleApplyLootModal()}
                className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
              >
                {isEs ? "Cargar loot" : "Load loot"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Saved Ping Card Preview Modal */}
      {viewingPing && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setViewingPing(null)}
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="wl-modal-surface wl-animate-card relative w-full max-w-[540px] overflow-hidden rounded-xl"
          >
            <div className="flex items-center justify-between border-b border-white/[0.09] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Coins className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14px] font-semibold text-zinc-50">
                  {isEs ? "Tarjeta de reparto" : "Split summary card"}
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

            <div className="space-y-4 p-5">
              <SplitSummaryCard
                data={pingRecordToCardData(viewingPing)}
                language={language}
              />

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleCopyPingText(viewingPing, true)}
                  className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px]"
                >
                  {copiedCardModal ? (
                    <>
                      <Check className="h-4 w-4 text-[#08080A]" />
                      <span>{t.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      <span>{t.copyTextBtn}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setViewingPing(null)}
                  className="wl-btn-secondary rounded-lg px-3.5 py-2 text-[13px]"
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
        contentTitle={contentTitle}
        activity={activity}
        initialChestSilver={activeChestSilver}
        initialParticipants={
          playerRows.length > 0
            ? playerRows.length
            : defaultPartySizeForActivity(activity)
        }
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
