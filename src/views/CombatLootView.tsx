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
  Plus,
  RotateCcw,
  ShieldAlert,
  Skull,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import {
  LootSplitWizard,
  pingRecordToCardData,
  SplitSummaryCard,
  type MissingPlayerAlert,
} from "../components/LootSplitWizard";
import { SilverInput } from "../components/SilverInput";
import { Panel } from "../components/ui";
import {
  ACTIVITY_PARTY_CAP,
  activityLabel,
  defaultPartySizeForActivity,
  formatCompactSilver,
  formatSilver,
  TEXT,
} from "../lib/i18n";
import { subscribeCombatLootUpdates } from "../lib/session";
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
  ManualResolution,
  PingSplitRecord,
  PlayerProfileSnapshot,
  SuspiciousWithdrawal,
} from "../types/pandora";

interface CombatLootViewProps {
  language: Language;
  activeProfile: GuildProfile | null;
  playerSnapshot: PlayerProfileSnapshot | null;
  onNotify: (msg: string) => void;
}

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
  onNotify,
}: CombatLootViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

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

  // Keep auto-generated title synced when language, activity, or UTC hour changes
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

  // Load persisted ping history from SQLite and subscribe to live party/combat/loot telemetry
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

  // Keep per-player Damage/Healing & weapon metrics synced with live telemetry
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

  // Re-run whenever UTC time filter or live loot updates arrive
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

  // Resolve real Albion icons for chest-only items without item_id via local catalog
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

  // Global Ctrl+V listener when not focused inside an editable field
  useEffect(() => {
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
        isEs
          ? "Cofre pegado y revisado."
          : "Chest pasted and checked.",
      );
    }
    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [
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
      .then((snap) => setLiveCombatLoot(snap.combat_loot))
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

  // Build unified per-player rows (merges pasted chest audit + live party/damage/healing/loot)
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

    // Include live party members who have damage/healing or are synced in party even before looting/depositing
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

    // Missing / problematic players always surface at the top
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

  return (
    <div className="space-y-5 pb-6">
      {/* Unified Content Header (frosted glass + hairline KPI strip + UTC hour picker, no Demo button) */}
      <Panel className="relative z-20">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl"
        >
          <div
            className="absolute inset-x-0 top-0 h-32"
            style={{
              background:
                "radial-gradient(ellipse 75% 80% at 20% 0%, rgba(226, 184, 102, 0.08), transparent 70%)",
            }}
          />
        </div>

        <div className="relative">
          {/* Top Line: Activity + Interactive UTC Hour Picker + Title + Primary Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:px-6 sm:py-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={activity}
                onChange={(e) =>
                  handleActivityChange(e.target.value as ActivityProfile)
                }
                className="wl-input rounded-xl px-3 py-2 text-[13px] font-semibold text-[#E2B866]"
              >
                {ACTIVITIES.map((act) => (
                  <option key={act} value={act}>
                    {activityLabel(act, language)}
                  </option>
                ))}
              </select>

              {/* UTC Hour Picker right next to the content dropdown */}
              <div ref={utcPickerRef} className="relative">
                <div className="inline-flex items-center overflow-hidden rounded-xl border border-white/[0.1] bg-[#101014]/70 backdrop-blur-md">
                  <button
                    type="button"
                    onClick={() =>
                      applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, -1))
                    }
                    title="-1h UTC"
                    aria-label="-1h UTC"
                    className="px-2 py-2 text-[#98989F] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomUtcDraft(sessionUtcHHMM);
                      setUtcPickerOpen((o) => !o);
                    }}
                    className="tabular-nums inline-flex items-center gap-1.5 border-x border-white/[0.07] px-2.5 py-2 text-[12.5px] font-semibold text-[#FAFAFA] transition-colors hover:bg-white/[0.05]"
                  >
                    <Clock className="h-3.5 w-3.5 text-[#E2B866]" />
                    <span>{sessionUtcHHMM} UTC</span>
                    <ChevronDown className="h-3 w-3 text-[#8E8E93]" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, 1))
                    }
                    title="+1h UTC"
                    aria-label="+1h UTC"
                    className="px-2 py-2 text-[#98989F] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                {utcPickerOpen && (
                  <div className="wl-modal-surface wl-animate-fade absolute top-full left-0 z-40 mt-2 w-72 rounded-2xl p-3.5">
                    <div className="flex items-center justify-between gap-2 pb-2.5">
                      <span className="text-[11.5px] font-semibold tracking-wide text-[#98989F]">
                        {isEs ? "Hora de sesión (UTC)" : "Session hour (UTC)"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          applySessionUtcHour(currentUtcHourHHMM());
                          setUtcPickerOpen(false);
                        }}
                        className="rounded-lg border border-[#E2B866]/30 bg-[#E2B866]/12 px-2 py-0.5 text-[11.5px] font-semibold text-[#E2B866] transition-colors hover:bg-[#E2B866]/20"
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
                            className={`tabular-nums rounded-lg py-1.5 text-[12px] font-semibold transition-colors ${
                              active
                                ? "bg-[#FAFAFA] text-[#08080A]"
                                : "border border-white/[0.07] bg-white/[0.03] text-[#D4D4D8] hover:bg-white/[0.08] hover:text-[#FAFAFA]"
                            }`}
                          >
                            {hour}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-3 flex items-center gap-2 border-t border-white/[0.07] pt-3">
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
                      <span className="text-[11.5px] font-medium text-[#8E8E93]">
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

                    <p className="mt-2.5 text-[11px] leading-snug text-[#8E8E93]">
                      {isEs
                        ? "Actualiza el título y filtra Pegar Cofre (Ctrl+V) desde esta hora UTC."
                        : "Updates the title and filters Paste Chest (Ctrl+V) from this UTC hour."}
                    </p>
                  </div>
                )}
              </div>

              <input
                value={contentTitle}
                onChange={(e) => handleTitleInputChange(e.target.value)}
                placeholder={isEs ? "Nombre del contenido" : "Content title"}
                className="wl-input w-48 rounded-xl px-3.5 py-2 text-[14px] font-semibold text-[#FAFAFA] sm:w-56"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Primary Action: Paste Chest (Ctrl+V) */}
              <div className="inline-flex items-center overflow-hidden rounded-xl border border-white/[0.14] bg-[#FAFAFA] text-[#08080A] shadow-sm">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleQuickPasteChest()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-semibold transition-colors hover:bg-white/90 active:scale-[0.98]"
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
                  className="border-l border-black/10 px-2.5 py-2 text-[#08080A]/75 transition-colors hover:bg-black/10 hover:text-[#08080A]"
                >
                  <Clock className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Direct Action: Import Loot */}
              <button
                type="button"
                onClick={() => setLootModalOpen(true)}
                className="wl-btn-secondary inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-[13px]"
              >
                <Upload className="h-4 w-4 text-[#E2B866]" />
                <span>{t.importLootBtn}</span>
              </button>

              {playerRows.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearContent}
                  title={isEs ? "Limpiar sesión" : "Clear session"}
                  className="wl-btn-secondary rounded-xl p-2 text-[#8E8E93] hover:text-[#FAFAFA]"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Unified Hairline Metrics Band (no nested sub-boxes or corner icon squares) */}
          <div className="grid grid-cols-1 divide-y divide-white/[0.06] border-t border-white/[0.06] sm:grid-cols-3 sm:divide-y-0 sm:divide-x">
            {/* Total Accumulated Silver */}
            <div className="px-6 py-4">
              <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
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
                    className="wl-input tabular-nums w-full rounded-lg px-2.5 py-1 text-[16px] font-bold text-[#E2B866]"
                    ariaLabel={t.accumulatedSilver}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingSilver(true)}
                  title={
                    isEs
                      ? "Pulsa para editar el total"
                      : "Click to edit total"
                  }
                  className="tabular-nums mt-1.5 block w-full truncate text-left text-[26px] font-semibold leading-snug tracking-tight text-[#E2B866] transition-opacity hover:opacity-85"
                >
                  {formatSilver(activeChestSilver, language)}
                  <span className="ml-1.5 text-[12px] font-medium text-[#8E8E93]">
                    silver
                  </span>
                </button>
              )}
            </div>

            {/* Participants with Activity Capacity */}
            <div className="px-6 py-4">
              <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium tracking-wide text-[#98989F]">
                <span>{t.participantsLabel}</span>
                {isOverCap ? (
                  <span className="tabular-nums text-[11px] font-semibold text-amber-300">
                    +{partyCount - partyCap} {isEs ? "extra" : "over"}
                  </span>
                ) : isAtCap ? (
                  <span className="text-[11px] font-semibold text-[#34D399]">
                    {isEs ? "Completo" : "Full"}
                  </span>
                ) : partyCap === null ? (
                  <span className="text-[11px] text-[#8E8E93]">
                    {isEs ? "Abierto" : "Open"}
                  </span>
                ) : null}
              </div>
              <div className="tabular-nums mt-1.5 flex items-baseline gap-1.5 leading-snug">
                <span
                  className={`text-[26px] font-semibold ${
                    isOverCap
                      ? "text-amber-300"
                      : isAtCap
                        ? "text-[#34D399]"
                        : "text-[#FAFAFA]"
                  }`}
                >
                  {partyCount}
                </span>
                {partyCap !== null && (
                  <span className="text-[15px] font-medium text-[#8E8E93]">
                    / {partyCap}
                  </span>
                )}
                {chestPreview && (
                  <span className="ml-1 truncate text-[12px] font-medium text-[#8E8E93]">
                    · +{chestPreview.total_deposits}{" "}
                    {isEs ? "en cofre" : "in chest"}
                  </span>
                )}
              </div>
              {partyCap !== null && (
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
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

            {/* Missing / Clean Status */}
            <div
              className={`px-6 py-4 transition-colors ${
                missingPlayersAlert.length > 0 ? "bg-[#F87171]/[0.06]" : ""
              }`}
            >
              <div className="text-[11.5px] font-medium tracking-wide text-[#98989F]">
                {t.missingLabel}
              </div>
              <div className="tabular-nums mt-1.5 flex items-baseline gap-2 leading-snug">
                {missingPlayersAlert.length > 0 ? (
                  <>
                    <span className="text-[26px] font-semibold text-[#F87171]">
                      {missingPlayersAlert.length}
                    </span>
                    <span className="truncate text-[12px] font-medium text-[#FCA5A5]">
                      {isEs
                        ? missingPlayersAlert.length === 1
                          ? "jugador pendiente"
                          : "jugadores pendientes"
                        : missingPlayersAlert.length === 1
                          ? "player pending"
                          : "players pending"}
                    </span>
                  </>
                ) : (
                  <span className="text-[22px] font-semibold text-[#34D399]">
                    {playerRows.length > 0
                      ? isEs
                        ? "Todo devuelto"
                        : "All returned"
                      : "—"}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Automatic UTC Filter Strip */}
          {filterSummary && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-6 py-2.5 text-[12px] text-[#98989F]">
              <div className="inline-flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-[#E2B866]" />
                <span className="tabular-nums">
                  {isEs ? "Filtro automático UTC:" : "Automatic UTC filter:"}{" "}
                  <strong className="text-[#FAFAFA]">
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
                  <span className="tabular-nums text-[11.5px] font-medium text-[#34D399]">
                    · {filterSummary.discarded_entries}{" "}
                    {isEs ? "anteriores ignorados" : "older ignored"}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setChestModalOpen(true)}
                className="text-[12px] font-medium text-[#98989F] underline decoration-white/20 underline-offset-4 hover:text-[#FAFAFA]"
              >
                {isEs ? "Cambiar ventana" : "Change window"}
              </button>
            </div>
          )}
        </div>
      </Panel>

      {/* Suspicious Withdrawals Alert Banner */}
      {auditReport && auditReport.suspicious_withdrawals.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F87171]/35 bg-[#F87171]/[0.1] px-4 py-3 text-[13px] text-[#FCA5A5]">
          <div className="flex items-center gap-2.5 font-semibold text-[#F87171]">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{t.suspiciousWithdrawalsTitle}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {auditReport.suspicious_withdrawals.map((w, idx) => (
              <span
                key={`${w.player_name}-${w.item_name}-${idx}`}
                className="tabular-nums rounded-lg border border-[#F87171]/30 bg-[#08080A]/80 px-2.5 py-1 text-[12px] text-[#FAFAFA]"
              >
                <strong className="text-[#F87171]">{w.player_name}</strong> ·{" "}
                {w.item_name}
                {w.enchantment > 0 ? ` .${w.enchantment}` : ""} (-
                {w.net_withdrawn})
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Live Per-Player Table */}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
              {isEs ? "Resumen por jugador" : "Player summary"}
            </h3>
            {liveCombatLoot?.connected && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/12 px-2 py-0.5 text-[11px] font-semibold text-[#34D399]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span>{isEs ? "En vivo" : "Live"}</span>
              </span>
            )}
          </div>

          {playerRows.length > 0 && (
            <div className="flex items-center gap-1.5">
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
                  className={`tabular-nums rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    rowFilter === key
                      ? key === "missing" && missingPlayersAlert.length > 0
                        ? "bg-[#F87171] font-semibold text-[#08080A]"
                        : "bg-[#FAFAFA] font-semibold text-[#08080A]"
                      : "border border-white/[0.07] bg-white/[0.04] text-[#98989F] hover:text-[#FAFAFA]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Subtle 1-line party sync hint when not yet synced in a live party */}
        {!liveCombatLoot?.in_party && (
          <div className="border-b border-white/[0.05] bg-white/[0.015] px-6 py-2 text-[12px] text-[#8E8E93]">
            {isEs
              ? "Si ya estabas en grupo, cambia de mapa para sincronizar la party."
              : "If you were already in a party, change zones to sync your group."}
          </div>
        )}

        {playerRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <h4 className="text-[15px] font-semibold text-[#FAFAFA]">
              {isEs
                ? "Sin datos en esta sesión"
                : "No session data yet"}
            </h4>
            <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-[#98989F]">
              {isEs
                ? "Las estadísticas del grupo, el daño/curación y el control de botín se llenarán aquí al usar Pegar Cofre (Ctrl+V), Importar Loot o al activar el seguimiento en vivo."
                : "Party stats, damage/healing, and loot tracking will populate here when you use Paste Chest (Ctrl+V), Import Loot, or enable live tracking."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-white/[0.08] bg-white/[0.02] text-[11px] font-semibold uppercase tracking-wider text-[#98989F]">
                  <th className="py-3 pr-3 pl-5">{t.colPlayer}</th>
                  <th className="px-3 py-3">{t.colDamageHeal}</th>
                  <th className="px-3 py-3">{t.colLooted}</th>
                  <th className="px-3 py-3">{t.colDeposited}</th>
                  <th className="py-3 pr-5 pl-3">{t.colMissing}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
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
                      {/* Player + Real Albion Icon */}
                      <td
                        className={`py-3.5 pr-3 pl-5 ${
                          row.hasIssue
                            ? "border-l-[3px] border-l-[#F87171]"
                            : "border-l-[3px] border-l-transparent"
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <AlbionItemIcon
                            itemId={row.weaponId}
                            size={38}
                            alt={row.playerName}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={`truncate text-[14px] font-semibold ${
                                  row.hasIssue
                                    ? "text-[#FCA5A5]"
                                    : "text-[#FAFAFA]"
                                }`}
                              >
                                {row.playerName}
                              </span>
                            </div>
                            {row.role && (
                              <span className="mt-0.5 inline-block rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10.5px] font-medium text-[#98989F]">
                                {row.role}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Damage / Healing */}
                      <td className="px-3 py-3.5">
                        {row.damage > 0 || row.healing > 0 ? (
                          <div className="w-36 space-y-1.5">
                            {row.damage > 0 && (
                              <div>
                                <div className="tabular-nums flex items-center justify-between text-[11.5px]">
                                  <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                                    <Flame className="h-3 w-3 text-[#F87171]" />
                                    {formatCompactStat(row.damage)}
                                  </span>
                                </div>
                                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                                  <div
                                    className="h-full rounded-full bg-gradient-to-r from-amber-500 to-rose-400"
                                    style={{ width: `${dmgPct}%` }}
                                  />
                                </div>
                              </div>
                            )}
                            {row.healing > 0 && (
                              <div>
                                <div className="tabular-nums flex items-center justify-between text-[11.5px]">
                                  <span className="inline-flex items-center gap-1 text-[#6EE7B7]">
                                    <Heart className="h-3 w-3 text-[#34D399]" />
                                    {formatCompactStat(row.healing)}
                                  </span>
                                </div>
                                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                                  <div
                                    className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300"
                                    style={{ width: `${healPct}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[12.5px] text-[#6E6E73]">—</span>
                        )}
                      </td>

                      {/* Looted */}
                      <td className="px-3 py-3.5">
                        {row.lootedItems.length === 0 ? (
                          <span className="text-[12.5px] text-[#6E6E73]">—</span>
                        ) : (
                          <div className="flex max-w-[260px] flex-wrap gap-1.5">
                            {row.lootedItems.map((item) => (
                              <div
                                key={`loot-${item.item_key}-${item.player_name}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141418] py-1 pr-2 pl-1 text-[12px]"
                              >
                                <AlbionItemIcon
                                  itemId={resolveIconForItem(item)}
                                  size={24}
                                  alt={item.item_name}
                                />
                                <span className="max-w-[145px] truncate font-medium text-[#FAFAFA]">
                                  {item.item_name}
                                </span>
                                <span className="tabular-nums text-[11px] font-semibold text-[#98989F]">
                                  ×{item.quantity_looted}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      {/* Deposited */}
                      <td className="px-3 py-3.5">
                        {row.depositedItems.length === 0 ? (
                          <span className="text-[12.5px] text-[#6E6E73]">—</span>
                        ) : (
                          <div className="flex max-w-[260px] flex-wrap gap-1.5">
                            {row.depositedItems.map((item) => (
                              <div
                                key={`dep-${item.item_key}-${item.player_name}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#34D399]/25 bg-[#34D399]/[0.08] py-1 pr-2 pl-1 text-[12px]"
                              >
                                <AlbionItemIcon
                                  itemId={resolveIconForItem(item)}
                                  size={24}
                                  alt={item.item_name}
                                />
                                <span className="max-w-[145px] truncate font-medium text-[#FAFAFA]">
                                  {item.item_name}
                                </span>
                                <span className="tabular-nums text-[11px] font-semibold text-[#34D399]">
                                  ×{item.quantity_deposited}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      {/* Missing (Clear Red Highlight) */}
                      <td className="py-3.5 pr-5 pl-3">
                        {!row.hasIssue ? (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#34D399]/30 bg-[#34D399]/10 px-2.5 py-1 text-[12px] font-semibold text-[#34D399]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>{t.allClearLabel}</span>
                          </span>
                        ) : (
                          <div className="space-y-1.5">
                            {row.missingItems.map((item) => (
                              <div
                                key={`miss-${item.item_key}-${item.player_name}`}
                                className="flex items-center justify-between gap-2 rounded-xl border border-[#F87171]/40 bg-[#F87171]/15 py-1.5 pr-2 pl-1.5"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <AlbionItemIcon
                                    itemId={resolveIconForItem(item)}
                                    size={26}
                                    alt={item.item_name}
                                  />
                                  <div className="min-w-0">
                                    <div className="truncate text-[12.5px] font-semibold text-[#FAFAFA]">
                                      {item.item_name}
                                      {item.enchantment > 0
                                        ? ` .${item.enchantment}`
                                        : ""}
                                    </div>
                                    <div className="tabular-nums text-[11px] font-semibold text-[#FCA5A5]">
                                      {isEs ? "Falta" : "Missing"} ×
                                      {item.quantity_missing}
                                      {item.estimated_missing_value > 0
                                        ? ` · ${formatCompactSilver(item.estimated_missing_value)}`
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
                                    className="rounded-lg border border-[#34D399]/30 bg-[#34D399]/15 p-1 text-[#34D399] transition-colors hover:bg-[#34D399]/25"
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
                                    className="rounded-lg border border-white/[0.12] bg-black/30 p-1 text-[#98989F] transition-colors hover:text-[#FAFAFA]"
                                  >
                                    <Skull className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            ))}

                            {row.withdrawals.map((w, idx) => (
                              <div
                                key={`wd-${w.item_name}-${idx}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/40 bg-[#F87171]/15 px-2.5 py-1 text-[12px] font-semibold text-[#FCA5A5]"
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
      </Panel>

      {/* Bottom Action Panel: Repartir Loot */}
      <Panel className="border-[#E2B866]/20 px-6 py-4.5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                {t.splitLootBtn}
              </h3>
              {activeChestSilver > 0 && (
                <span className="tabular-nums text-[13px] font-semibold text-[#E2B866]">
                  · {formatSilver(activeChestSilver, language)} silver
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12.5px] text-[#98989F]">
              {missingPlayersAlert.length > 0
                ? isEs
                  ? `Hay ${missingPlayersAlert.length} jugador(es) con objetos pendientes por devolver.`
                  : `${missingPlayersAlert.length} player(s) still have pending returns.`
                : isEs
                  ? "Calcula el reparto en 4 pasos rápidos y obtén tu tarjeta lista para Discord."
                  : "Split loot in 4 quick steps and get a screenshot-ready card for Discord."}
            </p>
          </div>

          <button
            type="button"
            onClick={openSplitWizard}
            className="wl-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-[14px]"
          >
            <Coins className="h-4 w-4" />
            <span>{t.splitLootBtn}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </Panel>

      {/* Persistent Ping / Split History */}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <History className="h-4 w-4 text-[#E2B866]" />
            <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
              {isEs ? "Historial de Pings" : "Ping History"}
            </h3>
            <span className="tabular-nums rounded-full border border-[#E2B866]/25 bg-[#E2B866]/10 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#E2B866]">
              {filteredPings.length}{" "}
              {filteredPings.length === 1 ? "ping" : "pings"} ·{" "}
              {formatCompactSilver(totalFilteredPingSilver, language)} silver
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setPingFilter("all")}
              className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                pingFilter === "all"
                  ? "bg-[#FAFAFA] font-semibold text-[#08080A]"
                  : "border border-white/[0.07] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
              }`}
            >
              {isEs ? "Todos" : "All"}
            </button>
            {ACTIVITIES.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => setPingFilter(act)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                  pingFilter === act
                    ? "bg-[#FAFAFA] font-semibold text-[#08080A]"
                    : "border border-white/[0.07] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
                }`}
              >
                {activityLabel(act, language)}
              </button>
            ))}
          </div>
        </div>

        {filteredPings.length === 0 ? (
          <div className="px-5 py-8 text-center text-[13px] text-[#8E8E93]">
            {pingHistory.length === 0
              ? isEs
                ? "Todavía no hay repartos guardados. Cada ping finalizado en Repartir Loot se guardará aquí automáticamente."
                : "No splits saved yet. Completed pings from Split Loot will appear here automatically."
              : isEs
                ? "No hay pings guardados para este tipo de contenido."
                : "No pings logged for this content type."}
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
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
                  className="flex flex-col gap-3 px-5 py-3.5 transition-colors hover:bg-white/[0.025] lg:flex-row lg:items-center lg:justify-between"
                >
                  {/* Identity: Badge, Title, UTC Timestamp, Caller/Scouts */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="shrink-0 rounded-md border border-[#E2B866]/30 bg-[#E2B866]/10 px-2 py-0.5 text-[11px] font-semibold text-[#E2B866]">
                        {activityLabel(ping.activity_type, language)}
                      </span>
                      <span className="truncate text-[14px] font-semibold text-[#FAFAFA]">
                        {ping.title}
                      </span>
                      <span className="tabular-nums shrink-0 text-[11.5px] text-[#8E8E93]">
                        {ping.utc_stamp}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-[#98989F]">
                      {extraParts.length > 0 ? (
                        <span className="tabular-nums">
                          {extraParts.join(" · ")}
                        </span>
                      ) : (
                        <span className="text-[#6E6E73]">
                          {isEs ? "Reparto directo" : "Direct split"}
                        </span>
                      )}
                      {ping.bank_repair_silver > 0 && (
                        <span className="tabular-nums text-[#8E8E93]">
                          · −{formatCompactSilver(ping.bank_repair_silver, language)}{" "}
                          {isEs ? "reparación" : "repair"}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Numbers + Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-4 sm:justify-end sm:gap-6">
                    <div className="flex items-center gap-5">
                      {/* Party count */}
                      <div className="min-w-[60px]">
                        <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#8E8E93]">
                          {isEs ? "Grupo" : "Party"}
                        </div>
                        <div
                          className={`tabular-nums mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold ${
                            pingOverCap
                              ? "text-amber-300"
                              : pingAtCap
                                ? "text-[#34D399]"
                                : "text-[#FAFAFA]"
                          }`}
                        >
                          <Users className="h-3.5 w-3.5 opacity-75" />
                          <span>
                            {ping.party_cap !== null
                              ? `${ping.participants_count}/${ping.party_cap}`
                              : ping.participants_count}
                          </span>
                        </div>
                      </div>

                      {/* Net chest */}
                      <div className="min-w-[100px] text-right">
                        <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#8E8E93]">
                          {isEs ? "Cofre neto" : "Net chest"}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[13px] font-semibold text-[#FAFAFA]">
                          {formatSilver(ping.net_chest_silver, language)}
                        </div>
                      </div>

                      {/* Payout per person */}
                      <div className="min-w-[106px] text-right">
                        <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#8E8E93]">
                          {isEs ? "Por persona" : "Per person"}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[14px] font-bold text-[#E2B866]">
                          {formatSilver(ping.per_person_silver, language)}
                        </div>
                      </div>
                    </div>

                    {/* 3 Icon Actions */}
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCopiedCardModal(false);
                          setViewingPing(ping);
                        }}
                        title={isEs ? "Ver tarjeta" : "View card"}
                        aria-label={isEs ? "Ver tarjeta" : "View card"}
                        className="rounded-lg border border-white/[0.09] bg-[#17171A] p-2 text-[#FAFAFA] transition-colors hover:border-[#E2B866]/40 hover:text-[#E2B866]"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyPingText(ping)}
                        title={t.copyTextBtn}
                        aria-label={t.copyTextBtn}
                        className={`rounded-lg border p-2 transition-colors ${
                          copiedPingId === ping.id
                            ? "border-[#34D399]/40 bg-[#34D399]/15 text-[#34D399]"
                            : "border-white/[0.09] bg-[#17171A] text-[#FAFAFA] hover:border-white/[0.2]"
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
                        className="rounded-lg border border-white/[0.09] bg-[#17171A] p-2 text-[#98989F] transition-colors hover:border-[#F87171]/40 hover:bg-[#F87171]/12 hover:text-[#F87171]"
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
      </Panel>

      {/* Paste Chest Modal (frosted translucency) */}
      {chestModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div className="wl-modal-surface wl-animate-card w-full max-w-[600px] overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <ClipboardPaste className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14.5px] font-semibold text-[#FAFAFA]">
                  {t.pasteChestBtn} (Ctrl+V)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setChestModalOpen(false)}
                className="rounded-lg p-1 text-[#8E8E93] hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5">
                <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#98989F]">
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
                    className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      timePreset === key
                        ? "bg-[#FAFAFA] font-semibold text-[#08080A]"
                        : "text-[#98989F] hover:bg-white/[0.06] hover:text-[#FAFAFA]"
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
                className="wl-input code-mono w-full resize-y rounded-xl p-3.5 text-[12.5px] leading-relaxed"
              />

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setChestModalOpen(false)}
                  className="wl-btn-secondary rounded-xl px-4 py-2 text-[13px]"
                >
                  {isEs ? "Cancelar" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleApplyChestModal()}
                  className="wl-btn-primary rounded-xl px-4 py-2 text-[13px]"
                >
                  {isEs ? "Aplicar cofre" : "Apply chest"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Import Loot Modal (frosted translucency) */}
      {lootModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div className="wl-modal-surface wl-animate-card w-full max-w-[600px] overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Upload className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14.5px] font-semibold text-[#FAFAFA]">
                  {t.importLootBtn}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLootModalOpen(false)}
                className="rounded-lg p-1 text-[#8E8E93] hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[70vh] space-y-3 overflow-y-auto p-5">
              {lootBatches.map((batch, idx) => (
                <div
                  key={batch.id}
                  className="space-y-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3.5"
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
                          className="p-1 text-[#8E8E93] hover:text-[#F87171]"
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
                        ? "Pega aquí la lista de objetos looteados o sube el archivo arriba..."
                        : "Paste looted items list here or upload a file above..."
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
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12.5px]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.addCaller}</span>
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setLootModalOpen(false)}
                className="wl-btn-secondary rounded-xl px-4 py-2 text-[13px]"
              >
                {isEs ? "Cancelar" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => void handleApplyLootModal()}
                className="wl-btn-primary rounded-xl px-4 py-2 text-[13px]"
              >
                {isEs ? "Cargar loot" : "Load loot"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Saved Ping Card Preview Modal (frosted translucency) */}
      {viewingPing && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setViewingPing(null)}
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="wl-modal-surface wl-animate-card relative w-full max-w-[540px] overflow-hidden rounded-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Coins className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14px] font-semibold text-[#FAFAFA]">
                  {isEs ? "Tarjeta de reparto" : "Split summary card"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewingPing(null)}
                aria-label={isEs ? "Cerrar" : "Close"}
                className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 sm:p-6">
              <SplitSummaryCard
                data={pingRecordToCardData(viewingPing)}
                language={language}
              />

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleCopyPingText(viewingPing, true)}
                  className="wl-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13.5px]"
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
                  className="wl-btn-secondary rounded-xl px-3.5 py-2 text-[13px]"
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
