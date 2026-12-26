import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  ClipboardCheck,
  ClipboardCopy,
  Download,
  FileSpreadsheet,
  Play,
  Plus,
  Save,
  ShieldAlert,
  Skull,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
} from "lucide-react";
import { activityLabel, formatSilver, TEXT } from "../lib/i18n";
import { api, copyToClipboard, downloadTextFile } from "../lib/tauri";
import type {
  ActivityProfile,
  AuditItemRecord,
  AuditItemStatus,
  AuditReport,
  ChestParseResult,
  DeathLossEntry,
  FineDestination,
  GuildProfile,
  Language,
  ManualResolution,
  SplitComputationResponse,
  SplitDbRecord,
  SplitExpense,
  SplitInput,
  SplitParticipantInput,
  TaxBase,
} from "../types/whiteledger";

interface CallerSlot {
  id: string;
  name: string;
  raw: string;
}

interface AuditorSplitsViewProps {
  language: Language;
  activeProfile: GuildProfile | null;
  onNotify: (msg: string) => void;
}

type WorkflowStep = "audit" | "split";

const ACTIVITIES: ActivityProfile[] = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
];

const ROLES = ["Caller", "Tank", "Healer", "Support", "DPS", "Scout"];

const DEMO_CHEST_LOG = `Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad
2026-03-14 20:45:00\tCallerRex\tEspada tallada del anciano\t2\t3\t1
2026-03-14 20:46:12\tTankIron\tBolsa del anciano\t1\t2\t2
2026-03-14 20:47:05\tDpsZed\tArco largo del anciano\t3\t2\t1
2026-03-14 20:47:40\tDpsZed\tArco largo del anciano\t3\t2\t-1`;

const DEMO_CALLER_1 = `timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name;estimated_value
2026-03-14T20:15:00Z;WL;WhiteLedger;CallerRex;T8_2H_CLEAVER_HELL@2;Espada tallada del anciano;1;;;WorldBoss;2450000
2026-03-14T20:16:00Z;WL;WhiteLedger;TankIron;T8_BAG@1;Bolsa del anciano;2;;;WorldBoss;380000
2026-03-14T20:18:00Z;WL;WhiteLedger;HealLuna;T8_MAIN_CURSEDSTAFF_AVALON@1;Invocador de sombras del anciano;1;;;WorldBoss;1850000
2026-03-14T20:20:00Z;WL;WhiteLedger;DpsZed;T8_2H_LONGBOW@3;Arco largo del anciano;1;;;WorldBoss;3200000`;

const DEMO_CALLER_2 = `timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name;estimated_value
2026-03-14T20:15:02Z;WL;WhiteLedger;CallerRex;T8_2H_CLEAVER_HELL@2;Espada tallada del anciano;1;;;WorldBoss;2450000`;

export function AuditorSplitsView({
  language,
  activeProfile,
  onNotify,
}: AuditorSplitsViewProps) {
  const t = TEXT[language];
  const [activeStep, setActiveStep] = useState<WorkflowStep>("audit");

  // --- Step 1: Audit State ---
  const [rawChestLog, setRawChestLog] = useState("");
  const [chestPreview, setChestPreview] = useState<ChestParseResult | null>(null);
  const [callers, setCallers] = useState<CallerSlot[]>([
    { id: "c1", name: "Caller-1", raw: "" },
  ]);
  const [deathLosses, setDeathLosses] = useState<DeathLossEntry[]>([]);
  const [resolutions, setResolutions] = useState<ManualResolution[]>([]);
  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);
  const [depositedValueInput, setDepositedValueInput] = useState<string>("");
  const [auditStatusFilter, setAuditStatusFilter] = useState<
    "all" | AuditItemStatus
  >("all");
  const [auditBusy, setAuditBusy] = useState(false);

  // --- Step 2: Split State ---
  const [sessionTitle, setSessionTitle] = useState("WB 20:00 UTC");
  const [activity, setActivity] = useState<ActivityProfile>(
    activeProfile?.economy.default_activity ?? "world_boss",
  );
  const [valuationKind, setValuationKind] = useState<
    "tab_discount" | "manual_closed_price"
  >("tab_discount");
  const [estimatedTabSilver, setEstimatedTabSilver] = useState<number>(50_000_000);
  const [tabDiscountPct, setTabDiscountPct] = useState<number>(
    (activeProfile?.economy.tab_discount_bps ?? 2000) / 100,
  );
  const [closedSilver, setClosedSilver] = useState<number>(40_000_000);
  const [guildTaxPct, setGuildTaxPct] = useState<number>(
    (activeProfile?.economy.default_guild_tax_bps ?? 1000) / 100,
  );
  const [taxBase, setTaxBase] = useState<TaxBase>("after_expenses");
  const [fineDestination, setFineDestination] = useState<FineDestination>(
    activeProfile?.economy.default_fine_destination ?? "guild_fund",
  );
  const [expenses, setExpenses] = useState<SplitExpense[]>([
    { label: "Reparación / Mapas", amount_silver: 1_500_000, reimburse_to: null },
  ]);
  const [participants, setParticipants] = useState<SplitParticipantInput[]>([
    {
      player_name: "ScoutEye",
      role: "Scout",
      pay_mode: {
        kind: "fixed_pay",
        amount_silver: activeProfile?.economy.default_scout_fixed_pay ?? 1_500_000,
      },
      fines: [],
    },
    {
      player_name: "CallerRex",
      role: "Caller",
      pay_mode: { kind: "weighted_share", weight_bps: 12_000, minutes_played: 60 },
      fines: [],
    },
    {
      player_name: "TankIron",
      role: "Tank",
      pay_mode: { kind: "weighted_share", weight_bps: 10_000, minutes_played: 60 },
      fines: [],
    },
    {
      player_name: "HealLuna",
      role: "Healer",
      pay_mode: { kind: "weighted_share", weight_bps: 10_000, minutes_played: 30 },
      fines: [],
    },
    {
      player_name: "DpsZed",
      role: "DPS",
      pay_mode: { kind: "weighted_share", weight_bps: 10_000, minutes_played: 60 },
      fines: [{ reason: "Pull temprano", amount_silver: 500_000 }],
    },
  ]);
  const [splitResponse, setSplitResponse] =
    useState<SplitComputationResponse | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [splitHistory, setSplitHistory] = useState<SplitDbRecord[]>([]);

  useEffect(() => {
    api
      .listSplitRecords(8)
      .then(setSplitHistory)
      .catch(() => {
        /* ignore outside Tauri */
      });
  }, []);

  // Parse chest log live when pasted via Ctrl+V
  useEffect(() => {
    if (!rawChestLog.trim()) {
      setChestPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      api
        .parseChestLog(rawChestLog)
        .then(setChestPreview)
        .catch(() => setChestPreview(null));
    }, 180);
    return () => clearTimeout(timer);
  }, [rawChestLog]);

  const computedDepositedSilver = useMemo(() => {
    if (!auditReport) return 0;
    return auditReport.items.reduce(
      (sum, item) => sum + item.quantity_deposited * item.estimated_unit_value,
      0,
    );
  }, [auditReport]);

  function applyActivityPreset(nextActivity: ActivityProfile) {
    setActivity(nextActivity);
    const preset = activeProfile?.economy.presets.find(
      (p) => p.activity === nextActivity,
    );
    if (preset) {
      setGuildTaxPct(preset.guild_tax_bps / 100);
      setTabDiscountPct(preset.tab_discount_bps / 100);
      setFineDestination(preset.fine_destination);
    }
  }

  async function executeAudit(
    overrideResolutions?: ManualResolution[],
    overrideDeaths?: DeathLossEntry[],
  ) {
    setAuditBusy(true);
    try {
      const chestRes = await api.parseChestLog(rawChestLog);
      setChestPreview(chestRes);

      const batches = [];
      for (const slot of callers) {
        if (!slot.raw.trim()) continue;
        const parsed = await api.parseExternalLootLog(slot.raw, slot.name);
        batches.push({
          caller_name: slot.name,
          events: parsed.events,
        });
      }

      const report = await api.runAudit({
        caller_batches: batches,
        chest_entries: chestRes.entries,
        death_losses: overrideDeaths ?? deathLosses,
        resolutions: overrideResolutions ?? resolutions,
        guild_members: activeProfile?.members ?? [],
        price_overrides: {},
        dedupe_window_secs: 5,
      });
      setAuditReport(report);
      const depSum = report.items.reduce(
        (sum, item) => sum + item.quantity_deposited * item.estimated_unit_value,
        0,
      );
      if (depSum > 0) {
        setDepositedValueInput(String(depSum));
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
      setAuditBusy(false);
    }
  }

  function loadWbDemo() {
    setActiveStep("audit");
    setRawChestLog(DEMO_CHEST_LOG);
    setCallers([
      { id: "c1", name: "Caller-Alpha", raw: DEMO_CALLER_1 },
      { id: "c2", name: "Caller-Beta", raw: DEMO_CALLER_2 },
    ]);
    setDeathLosses([
      {
        player: "HealLuna",
        item_id: "T8_MAIN_CURSEDSTAFF_AVALON@1",
        item_name: "Invocador de sombras del anciano",
        enchantment: 1,
        quantity: 1,
        kill_event_id: 984210,
      },
    ]);
    setResolutions([]);
    setSessionTitle("WB Lymhurst 20:00 UTC");
    applyActivityPreset("world_boss");
    onNotify(
      language === "es"
        ? "Datos demo de World Boss cargados. Pulsa Ejecutar Auditoría."
        : "World Boss demo loaded. Click Run Anti-Rats Audit.",
    );
  }

  async function markItemResolved(item: AuditItemRecord) {
    const note =
      language === "es"
        ? "Resuelto manualmente por oficial"
        : "Manually resolved by officer";
    const next: ManualResolution[] = [
      ...resolutions,
      {
        player: item.player_name,
        item_key: item.item_key,
        quantity: item.quantity_missing,
        note,
      },
    ];
    setResolutions(next);
    await executeAudit(next, deathLosses);
  }

  async function markItemLostOnDeath(item: AuditItemRecord) {
    const next: DeathLossEntry[] = [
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
    setDeathLosses(next);
    await executeAudit(resolutions, next);
  }

  async function handleExportAudit(kind: "discord" | "csv" | "json") {
    if (!auditReport) return;
    try {
      const exp = await api.exportAudit(auditReport, sessionTitle, language);
      if (kind === "discord") {
        await copyToClipboard(exp.discord_markdown);
        onNotify(t.copied);
      } else if (kind === "csv") {
        downloadTextFile(exp.csv, "whiteledger-audit.csv", "text/csv");
      } else {
        downloadTextFile(exp.json, "whiteledger-audit.json", "application/json");
      }
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleSaveAuditSession() {
    if (!auditReport) return;
    try {
      await api.saveAuditSession({
        title: sessionTitle,
        activity_type: activity,
        raw_chest_logs: rawChestLog,
        raw_loot_logs: callers.map((c) => `# ${c.name}\n${c.raw}`).join("\n\n"),
        report: auditReport,
      });
      onNotify(
        language === "es"
          ? "Sesión de auditoría guardada."
          : "Audit session saved.",
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  function handleSendDepositedToSplit() {
    if (!auditReport) return;

    const parsedManual = Math.max(
      0,
      Math.trunc(Number(depositedValueInput.replace(/[^0-9]/g, "")) || 0),
    );
    const depositedValue =
      parsedManual > 0 ? parsedManual : computedDepositedSilver;

    if (depositedValue > 0) {
      if (valuationKind === "tab_discount") {
        setEstimatedTabSilver(depositedValue);
      } else {
        setClosedSilver(depositedValue);
      }
    }

    let addedPlayers = 0;
    if (auditReport.players.length > 0) {
      const fineByPlayer = new Map<string, number>();
      for (const pl of auditReport.players) {
        if (pl.estimated_missing_silver > 0) {
          fineByPlayer.set(
            pl.player_name.toLowerCase(),
            pl.estimated_missing_silver,
          );
        }
      }

      const existingNames = new Set(
        participants.map((p) => p.player_name.toLowerCase()),
      );
      const additions: SplitParticipantInput[] = [];
      for (const pl of auditReport.players) {
        if (!existingNames.has(pl.player_name.toLowerCase())) {
          additions.push({
            player_name: pl.player_name,
            role: "DPS",
            pay_mode: {
              kind: "weighted_share",
              weight_bps: 10_000,
              minutes_played: 60,
            },
            fines:
              pl.estimated_missing_silver > 0
                ? [
                    {
                      reason:
                        language === "es"
                          ? "Ítems faltantes auditoría"
                          : "Missing audit items",
                      amount_silver: pl.estimated_missing_silver,
                    },
                  ]
                : [],
          });
        }
      }
      addedPlayers = additions.length;
      if (additions.length > 0 || fineByPlayer.size > 0) {
        setParticipants((prev) => {
          const updated = prev.map((p) => {
            const missingFine = fineByPlayer.get(p.player_name.toLowerCase());
            if (missingFine && p.fines.length === 0) {
              return {
                ...p,
                fines: [
                  {
                    reason:
                      language === "es"
                        ? "Ítems faltantes auditoría"
                        : "Missing audit items",
                    amount_silver: missingFine,
                  },
                ],
              };
            }
            return p;
          });
          return [...updated, ...additions];
        });
      }
    }

    setActiveStep("split");
    if (depositedValue > 0) {
      onNotify(
        language === "es"
          ? `Valor depositado (${formatSilver(depositedValue, language)} silver) enviado al Split${addedPlayers > 0 ? ` junto con ${addedPlayers} jugadores` : ""}.`
          : `Deposited value (${formatSilver(depositedValue, language)} silver) sent to Split${addedPlayers > 0 ? ` along with ${addedPlayers} players` : ""}.`,
      );
    } else {
      onNotify(
        language === "es"
          ? `Jugadores enviados a la Calculadora de Split. Introduce el valor del tab para calcular.`
          : `Players sent to Split Calculator. Enter the tab value to calculate.`,
      );
    }
  }

  async function handleCalculateSplit(saveToHistory: boolean) {
    setSplitError(null);
    const input: SplitInput = {
      session_title: sessionTitle,
      activity,
      valuation:
        valuationKind === "tab_discount"
          ? {
              mode: "tab_discount",
              estimated_tab_silver: Math.max(0, Math.trunc(estimatedTabSilver)),
              discount_bps: Math.min(
                10_000,
                Math.max(0, Math.round(tabDiscountPct * 100)),
              ),
            }
          : {
              mode: "manual_closed_price",
              closed_silver: Math.max(0, Math.trunc(closedSilver)),
            },
      expenses: expenses
        .filter((e) => e.amount_silver > 0)
        .map((e) => ({
          ...e,
          amount_silver: Math.trunc(e.amount_silver),
        })),
      guild_tax_bps: Math.min(
        10_000,
        Math.max(0, Math.round(guildTaxPct * 100)),
      ),
      tax_base: taxBase,
      fine_destination: fineDestination,
      participants: participants.filter((p) => p.player_name.trim().length > 0),
    };

    try {
      const resp = await api.calculateSplit(input, language, saveToHistory);
      setSplitResponse(resp);
      if (saveToHistory) {
        const latest = await api.listSplitRecords(8);
        setSplitHistory(latest);
        onNotify(
          language === "es"
            ? "Split calculado y guardado."
            : "Split calculated and saved.",
        );
      }
    } catch (err) {
      setSplitError(String(err));
    }
  }

  function handleCsvUpload(slotId: string, file: File | null) {
    if (!file) return;
    file.text().then((content) => {
      setCallers((prev) =>
        prev.map((c) => (c.id === slotId ? { ...c, raw: content } : c)),
      );
    });
  }

  const filteredAuditItems = useMemo(() => {
    if (!auditReport) return [];
    if (auditStatusFilter === "all") return auditReport.items;
    return auditReport.items.filter((i) => i.status === auditStatusFilter);
  }, [auditReport, auditStatusFilter]);

  function statusBadge(status: AuditItemStatus) {
    switch (status) {
      case "missing":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-xs font-medium text-rose-300">
            <AlertTriangle className="h-3 w-3" />
            {t.statusMissing}
          </span>
        );
      case "deposited":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-300">
            <CheckCircle2 className="h-3 w-3" />
            {t.statusDeposited}
          </span>
        );
      case "lost_on_death":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-xs font-medium text-sky-300">
            <Skull className="h-3 w-3" />
            {t.statusLostOnDeath}
          </span>
        );
      case "resolved":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
            {t.statusResolved}
          </span>
        );
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-100">
            {t.auditorTitle}
          </h2>
          <p className="mt-1 text-sm text-zinc-400">{t.auditorSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={loadWbDemo}
          className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-amber-500/50 hover:text-amber-200"
        >
          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
          {t.loadWbDemo}
        </button>
      </div>

      {/* 2-Step Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-1.5">
        <button
          type="button"
          onClick={() => setActiveStep("audit")}
          className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition ${
            activeStep === "audit"
              ? "border border-amber-500/40 bg-amber-500/15 text-amber-200 shadow-sm"
              : "border border-transparent text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100"
          }`}
        >
          <ClipboardCheck className="h-4 w-4" />
          <span>{t.stepAuditTab}</span>
          {auditReport && (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                auditReport.counts_by_status.missing > 0
                  ? "bg-rose-500/20 text-rose-300"
                  : "bg-emerald-500/20 text-emerald-300"
              }`}
            >
              {auditReport.counts_by_status.missing > 0
                ? `${auditReport.counts_by_status.missing} ${t.statusMissing.toLowerCase()}`
                : `${auditReport.items.length} OK`}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveStep("split")}
          className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition ${
            activeStep === "split"
              ? "border border-amber-500/40 bg-amber-500/15 text-amber-200 shadow-sm"
              : "border border-transparent text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100"
          }`}
        >
          <Calculator className="h-4 w-4" />
          <span>{t.stepSplitTab}</span>
          <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-medium tabular-nums text-zinc-300">
            {participants.length}
          </span>
        </button>
      </div>

      {/* STEP 1: AUDITAR COFRE */}
      {activeStep === "audit" && (
        <div className="space-y-6">
          <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {/* Direct Chest Log Paste */}
            <div className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <div className="mb-2 flex items-center justify-between">
                <label className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  {t.chestLogLabel}
                </label>
                {chestPreview && (
                  <div className="flex items-center gap-2 text-xs tabular-nums">
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                      +{chestPreview.total_deposits}
                    </span>
                    <span className="rounded bg-rose-500/15 px-2 py-0.5 text-rose-300">
                      -{chestPreview.total_withdrawals}
                    </span>
                    {chestPreview.detected_language && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 uppercase text-zinc-400">
                        {chestPreview.detected_language}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <textarea
                value={rawChestLog}
                onChange={(e) => setRawChestLog(e.target.value)}
                placeholder={t.chestLogPlaceholder}
                rows={8}
                className="w-full flex-1 resize-y rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none"
              />
              {chestPreview && chestPreview.warnings.length > 0 && (
                <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                  {chestPreview.warnings[0]} ({chestPreview.warnings.length})
                </div>
              )}
            </div>

            {/* Optional Multi-Caller External Logs */}
            <div className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  {t.multiCallerTitle}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setCallers((prev) => [
                      ...prev,
                      {
                        id: `c-${Date.now()}`,
                        name: `Caller-${prev.length + 1}`,
                        raw: "",
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t.addCaller}
                </button>
              </div>

              <div className="space-y-3">
                {callers.map((slot, idx) => (
                  <div
                    key={slot.id}
                    className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <input
                        value={slot.name}
                        onChange={(e) =>
                          setCallers((prev) =>
                            prev.map((c) =>
                              c.id === slot.id
                                ? { ...c, name: e.target.value }
                                : c,
                            ),
                          )
                        }
                        className="w-40 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs font-medium text-zinc-200 focus:border-amber-500/60 focus:outline-none"
                      />
                      <div className="flex items-center gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800">
                          <Upload className="h-3 w-3" />
                          {t.importCsvFile}
                          <input
                            type="file"
                            accept=".csv,.txt,.tsv"
                            className="hidden"
                            onChange={(e) =>
                              handleCsvUpload(
                                slot.id,
                                e.target.files?.[0] ?? null,
                              )
                            }
                          />
                        </label>
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setCallers((prev) =>
                                prev.filter((c) => c.id !== slot.id),
                              )
                            }
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      value={slot.raw}
                      onChange={(e) =>
                        setCallers((prev) =>
                          prev.map((c) =>
                            c.id === slot.id ? { ...c, raw: e.target.value } : c,
                          ),
                        )
                      }
                      placeholder="timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;..."
                      rows={callers.length > 1 ? 3 : 5}
                      className="w-full resize-y rounded border border-zinc-800/80 bg-zinc-900/60 p-2 font-mono text-[11px] text-zinc-300 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none"
                    />
                  </div>
                ))}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={auditBusy}
                  onClick={() => void executeAudit()}
                  className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {t.runAuditBtn}
                </button>
                {auditReport && (
                  <button
                    type="button"
                    onClick={() => void handleSaveAuditSession()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {t.saveAuditBtn}
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* Anti-Rats Audit Results Table + Send to Split Bridge */}
          {auditReport && (
            <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Anti-Ratas — {auditReport.items.length}{" "}
                    {language === "es" ? "registros" : "records"}
                  </h3>
                  {auditReport.merge_summary.callers.length > 0 && (
                    <span className="rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                      {t.multiCallerMerged}:{" "}
                      {auditReport.merge_summary.total_raw_events} →{" "}
                      {auditReport.merge_summary.merged_events_count} (-
                      {auditReport.merge_summary.deduplicated_events} dup)
                    </span>
                  )}
                  {auditReport.total_estimated_missing_silver > 0 && (
                    <span className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-rose-300">
                      {t.missingSilverEst}:{" "}
                      {formatSilver(
                        auditReport.total_estimated_missing_silver,
                        language,
                      )}{" "}
                      silver
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleExportAudit("discord")}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" />
                    {t.copyDiscord}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportAudit("csv")}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportAudit("json")}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    JSON
                  </button>
                </div>
              </div>

              {/* 1-Click Bridge: Send Deposited Value + Players to Step 2 */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="text-xs font-medium text-emerald-200">
                    {t.depositedValueLabel}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={100000}
                    value={depositedValueInput}
                    onChange={(e) => setDepositedValueInput(e.target.value)}
                    placeholder={
                      computedDepositedSilver > 0
                        ? String(computedDepositedSilver)
                        : "0"
                    }
                    className="w-44 rounded-lg border border-emerald-500/40 bg-zinc-950 px-3 py-1.5 text-xs font-semibold tabular-nums text-emerald-200 placeholder:text-zinc-600 focus:border-emerald-400 focus:outline-none"
                  />
                  {computedDepositedSilver > 0 && (
                    <span className="text-[11px] tabular-nums text-zinc-400">
                      {language === "es" ? "Detectado en log:" : "Detected from log:"}{" "}
                      <strong className="text-emerald-300">
                        {formatSilver(computedDepositedSilver, language)}
                      </strong>
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleSendDepositedToSplit}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                >
                  <span>{t.sendDepositedToSplitBtn}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Suspicious Withdrawals Alert */}
              {auditReport.suspicious_withdrawals.length > 0 && (
                <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                    <ShieldAlert className="h-4 w-4" />
                    {t.suspiciousWithdrawalsTitle}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {auditReport.suspicious_withdrawals.map((w, idx) => (
                      <span
                        key={`${w.player_name}-${w.item_name}-${idx}`}
                        className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-xs text-rose-200"
                      >
                        <strong>{w.player_name}</strong>: {w.item_name} .
                        {w.enchantment} (-{w.net_withdrawn})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Status Filter Pills */}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {(
                  [
                    ["all", `${t.statusAll} (${auditReport.items.length})`],
                    [
                      "missing",
                      `${t.statusMissing} (${auditReport.counts_by_status.missing})`,
                    ],
                    [
                      "deposited",
                      `${t.statusDeposited} (${auditReport.counts_by_status.deposited})`,
                    ],
                    [
                      "lost_on_death",
                      `${t.statusLostOnDeath} (${auditReport.counts_by_status.lost_on_death})`,
                    ],
                    [
                      "resolved",
                      `${t.statusResolved} (${auditReport.counts_by_status.resolved})`,
                    ],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setAuditStatusFilter(val)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      auditStatusFilter === val
                        ? "bg-zinc-100 text-zinc-950"
                        : "bg-zinc-800 text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Items Table */}
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wider text-zinc-500">
                      <th className="py-2 pr-3">
                        {language === "es" ? "Jugador" : "Player"}
                      </th>
                      <th className="py-2 pr-3">
                        {language === "es" ? "Objeto" : "Item"}
                      </th>
                      <th className="py-2 pr-3 text-right">Loot</th>
                      <th className="py-2 pr-3 text-right">Dep.</th>
                      <th className="py-2 pr-3 text-right">Ret.</th>
                      <th className="py-2 pr-3 text-right">
                        {language === "es" ? "Falta" : "Miss"}
                      </th>
                      <th className="py-2 pr-3">
                        {language === "es" ? "Estado" : "Status"}
                      </th>
                      <th className="py-2 pr-3">Callers</th>
                      <th className="py-2 text-right">
                        {language === "es" ? "Acciones" : "Actions"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {filteredAuditItems.map((item) => (
                      <tr
                        key={`${item.player_name}-${item.item_key}`}
                        className="hover:bg-zinc-800/30"
                      >
                        <td className="py-2 pr-3 font-medium text-zinc-100">
                          {item.player_name}
                        </td>
                        <td className="py-2 pr-3 text-zinc-300">
                          {item.item_name}
                          {item.enchantment > 0 && (
                            <span className="ml-1 rounded bg-zinc-800 px-1 text-[10px] text-amber-300">
                              .{item.enchantment}
                            </span>
                          )}
                          {item.notes && (
                            <div className="text-[10px] text-zinc-500">
                              {item.notes}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums text-zinc-300">
                          {item.quantity_looted}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums text-emerald-300">
                          {item.quantity_deposited}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums text-rose-300">
                          {item.quantity_withdrawn}
                        </td>
                        <td className="py-2 pr-3 text-right font-semibold tabular-nums text-rose-300">
                          {item.quantity_missing}
                        </td>
                        <td className="py-2 pr-3">{statusBadge(item.status)}</td>
                        <td className="py-2 pr-3 text-[11px] text-zinc-400">
                          {item.caller_sources.join(", ") || "—"}
                        </td>
                        <td className="py-2 text-right">
                          {item.status === "missing" ? (
                            <div className="inline-flex gap-1">
                              <button
                                type="button"
                                onClick={() => void markItemResolved(item)}
                                className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200 hover:bg-amber-500/20"
                              >
                                {t.markResolved}
                              </button>
                              <button
                                type="button"
                                onClick={() => void markItemLostOnDeath(item)}
                                className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/20"
                              >
                                {t.markLostDeath}
                              </button>
                            </div>
                          ) : (
                            <span className="text-zinc-600">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* STEP 2: CALCULADORA DE SPLIT */}
      {activeStep === "split" && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
            <h3 className="text-base font-semibold text-zinc-100">
              {t.splitTitle}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {ACTIVITIES.map((act) => (
                <button
                  key={act}
                  type="button"
                  onClick={() => applyActivityPreset(act)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    activity === act
                      ? "bg-amber-500 text-zinc-950"
                      : "border border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {activityLabel(act, language)}
                </button>
              ))}
            </div>
          </div>

          {/* Valuation & Tax Controls */}
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.sessionTitleLabel}
              </label>
              <input
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-500/60 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {language === "es" ? "Modo de valoración" : "Valuation mode"}
              </label>
              <div className="flex rounded-lg border border-zinc-800 bg-zinc-950 p-1">
                <button
                  type="button"
                  onClick={() => setValuationKind("tab_discount")}
                  className={`flex-1 rounded px-2 py-1 text-xs font-medium ${
                    valuationKind === "tab_discount"
                      ? "bg-zinc-800 text-amber-300"
                      : "text-zinc-500"
                  }`}
                >
                  {t.valuationTabDiscount}
                </button>
                <button
                  type="button"
                  onClick={() => setValuationKind("manual_closed_price")}
                  className={`flex-1 rounded px-2 py-1 text-xs font-medium ${
                    valuationKind === "manual_closed_price"
                      ? "bg-zinc-800 text-amber-300"
                      : "text-zinc-500"
                  }`}
                >
                  {t.valuationManualClosed}
                </button>
              </div>
            </div>

            {valuationKind === "tab_discount" ? (
              <>
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">
                    {t.estimatedTabSilver}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={100000}
                    value={estimatedTabSilver}
                    onChange={(e) =>
                      setEstimatedTabSilver(Number(e.target.value) || 0)
                    }
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">
                    {t.tabDiscountPct}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={tabDiscountPct}
                    onChange={(e) =>
                      setTabDiscountPct(Number(e.target.value) || 0)
                    }
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              </>
            ) : (
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs text-zinc-400">
                  {t.closedSilver}
                </label>
                <input
                  type="number"
                  min={0}
                  step={100000}
                  value={closedSilver}
                  onChange={(e) => setClosedSilver(Number(e.target.value) || 0)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100 focus:border-amber-500/60 focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.guildTaxPct}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={guildTaxPct}
                onChange={(e) => setGuildTaxPct(Number(e.target.value) || 0)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100 focus:border-amber-500/60 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.taxBaseLabel}
              </label>
              <select
                value={taxBase}
                onChange={(e) => setTaxBase(e.target.value as TaxBase)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-500/60 focus:outline-none"
              >
                <option value="after_expenses">{t.taxAfterExpenses}</option>
                <option value="effective_gross">{t.taxEffectiveGross}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.fineDestLabel}
              </label>
              <select
                value={fineDestination}
                onChange={(e) =>
                  setFineDestination(e.target.value as FineDestination)
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-500/60 focus:outline-none"
              >
                <option value="guild_fund">{t.fineDestGuild}</option>
                <option value="redistribute_to_party">{t.fineDestParty}</option>
              </select>
            </div>
          </div>

          {/* Prior Expenses */}
          <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300">
                {t.priorExpenses}
              </span>
              <button
                type="button"
                onClick={() =>
                  setExpenses((prev) => [
                    ...prev,
                    { label: "", amount_silver: 0, reimburse_to: null },
                  ])
                }
                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
              >
                <Plus className="h-3 w-3" />
                {t.addExpense}
              </button>
            </div>
            <div className="space-y-2">
              {expenses.map((exp, idx) => (
                <div key={idx} className="flex flex-wrap items-center gap-2">
                  <input
                    value={exp.label}
                    onChange={(e) =>
                      setExpenses((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, label: e.target.value } : item,
                        ),
                      )
                    }
                    placeholder={language === "es" ? "Concepto" : "Label"}
                    className="min-w-44 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-500/60 focus:outline-none"
                  />
                  <input
                    type="number"
                    min={0}
                    step={50000}
                    value={exp.amount_silver}
                    onChange={(e) =>
                      setExpenses((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? {
                                ...item,
                                amount_silver: Number(e.target.value) || 0,
                              }
                            : item,
                        ),
                      )
                    }
                    className="w-40 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs tabular-nums text-zinc-200 focus:border-amber-500/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setExpenses((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="p-1 text-zinc-500 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Participants Table */}
          <div className="mt-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                {t.participantsTitle} ({participants.length})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setParticipants((prev) => [
                      ...prev,
                      {
                        player_name: `Scout-${prev.length + 1}`,
                        role: "Scout",
                        pay_mode: {
                          kind: "fixed_pay",
                          amount_silver:
                            activeProfile?.economy.default_scout_fixed_pay ??
                            1_500_000,
                        },
                        fines: [],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20"
                >
                  {t.addScout}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setParticipants((prev) => [
                      ...prev,
                      {
                        player_name: `Player-${prev.length + 1}`,
                        role: "DPS",
                        pay_mode: {
                          kind: "weighted_share",
                          weight_bps: 10_000,
                          minutes_played: 60,
                        },
                        fines: [],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  {t.addParticipant}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-zinc-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-950 text-[11px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-3 py-2">
                      {language === "es" ? "Jugador" : "Player"}
                    </th>
                    <th className="px-2 py-2">
                      {language === "es" ? "Rol" : "Role"}
                    </th>
                    <th className="px-2 py-2">
                      {language === "es" ? "Modalidad" : "Pay Mode"}
                    </th>
                    <th className="px-2 py-2">
                      {language === "es" ? "Peso / Fijo" : "Weight / Fixed"}
                    </th>
                    <th className="px-2 py-2">
                      {language === "es" ? "Minutos" : "Minutes"}
                    </th>
                    <th className="px-2 py-2">
                      {language === "es" ? "Multa (silver)" : "Fine"}
                    </th>
                    <th className="px-2 py-2">
                      {language === "es" ? "Motivo multa" : "Reason"}
                    </th>
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80 bg-zinc-900/40">
                  {participants.map((p, idx) => {
                    const firstFine = p.fines[0] ?? {
                      reason: "",
                      amount_silver: 0,
                    };
                    return (
                      <tr key={idx}>
                        <td className="px-2 py-1.5">
                          <input
                            value={p.player_name}
                            onChange={(e) =>
                              setParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, player_name: e.target.value }
                                    : item,
                                ),
                              )
                            }
                            className="w-32 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 focus:border-amber-500/60 focus:outline-none"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <select
                            value={p.role}
                            onChange={(e) =>
                              setParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, role: e.target.value }
                                    : item,
                                ),
                              )
                            }
                            className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-1.5">
                          <select
                            value={p.pay_mode.kind}
                            onChange={(e) => {
                              const kind = e.target.value;
                              setParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        pay_mode:
                                          kind === "fixed_pay"
                                            ? {
                                                kind: "fixed_pay",
                                                amount_silver: 1_500_000,
                                              }
                                            : {
                                                kind: "weighted_share",
                                                weight_bps: 10_000,
                                                minutes_played: 60,
                                              },
                                      }
                                    : item,
                                ),
                              );
                            }}
                            className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
                          >
                            <option value="weighted_share">
                              {language === "es" ? "Ponderado" : "Weighted"}
                            </option>
                            <option value="fixed_pay">
                              {language === "es" ? "Pago Fijo" : "Fixed Pay"}
                            </option>
                          </select>
                        </td>
                        <td className="px-2 py-1.5">
                          {p.pay_mode.kind === "fixed_pay" ? (
                            <input
                              type="number"
                              min={0}
                              step={100000}
                              value={p.pay_mode.amount_silver}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                setParticipants((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          pay_mode: {
                                            kind: "fixed_pay",
                                            amount_silver: val,
                                          },
                                        }
                                      : item,
                                  ),
                                );
                              }}
                              className="w-28 rounded border border-amber-500/40 bg-zinc-950 px-2 py-1 text-xs tabular-nums text-amber-200"
                            />
                          ) : (
                            <input
                              type="number"
                              min={0}
                              max={3}
                              step={0.1}
                              value={p.pay_mode.weight_bps / 10_000}
                              onChange={(e) => {
                                const mult = Number(e.target.value) || 0;
                                setParticipants((prev) =>
                                  prev.map((item, i) =>
                                    i === idx &&
                                    item.pay_mode.kind === "weighted_share"
                                      ? {
                                          ...item,
                                          pay_mode: {
                                            ...item.pay_mode,
                                            weight_bps: Math.round(
                                              mult * 10_000,
                                            ),
                                          },
                                        }
                                      : item,
                                  ),
                                );
                              }}
                              className="w-20 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs tabular-nums text-zinc-200"
                            />
                          )}
                        </td>
                        <td className="px-2 py-1.5">
                          {p.pay_mode.kind === "weighted_share" ? (
                            <input
                              type="number"
                              min={0}
                              step={5}
                              value={p.pay_mode.minutes_played}
                              onChange={(e) => {
                                const mins = Math.max(
                                  0,
                                  Math.trunc(Number(e.target.value) || 0),
                                );
                                setParticipants((prev) =>
                                  prev.map((item, i) =>
                                    i === idx &&
                                    item.pay_mode.kind === "weighted_share"
                                      ? {
                                          ...item,
                                          pay_mode: {
                                            ...item.pay_mode,
                                            minutes_played: mins,
                                          },
                                        }
                                      : item,
                                  ),
                                );
                              }}
                              className="w-16 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs tabular-nums text-zinc-200"
                            />
                          ) : (
                            <span className="text-zinc-600">—</span>
                          )}
                        </td>
                        <td className="px-2 py-1.5">
                          <input
                            type="number"
                            min={0}
                            step={50000}
                            value={firstFine.amount_silver}
                            onChange={(e) => {
                              const amt = Math.max(
                                0,
                                Math.trunc(Number(e.target.value) || 0),
                              );
                              setParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        fines:
                                          amt > 0
                                            ? [
                                                {
                                                  reason: firstFine.reason,
                                                  amount_silver: amt,
                                                },
                                              ]
                                            : [],
                                      }
                                    : item,
                                ),
                              );
                            }}
                            className="w-28 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs tabular-nums text-rose-200"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <input
                            value={firstFine.reason}
                            onChange={(e) => {
                              const reason = e.target.value;
                              setParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        fines:
                                          firstFine.amount_silver > 0 || reason
                                            ? [
                                                {
                                                  reason,
                                                  amount_silver:
                                                    firstFine.amount_silver,
                                                },
                                              ]
                                            : [],
                                      }
                                    : item,
                                ),
                              );
                            }}
                            placeholder="—"
                            className="w-32 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300"
                          />
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setParticipants((prev) =>
                                prev.filter((_, i) => i !== idx),
                              )
                            }
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Split Actions */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCalculateSplit(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
            >
              <Play className="h-3.5 w-3.5" />
              {t.calculateSplitBtn}
            </button>
            <button
              type="button"
              onClick={() => void handleCalculateSplit(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
            >
              <Save className="h-3.5 w-3.5" />
              {t.saveSplitBtn}
            </button>
          </div>

          {splitError && (
            <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {splitError}
            </div>
          )}

          {/* Split Result Output */}
          {splitResponse && (
            <div className="mt-5 space-y-4 border-t border-zinc-800 pt-4">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <MetricCard
                  label={
                    language === "es" ? "Bruto efectivo" : "Effective Gross"
                  }
                  value={formatSilver(
                    splitResponse.result.effective_gross_silver,
                    language,
                  )}
                />
                <MetricCard
                  label={language === "es" ? "Gastos previos" : "Expenses"}
                  value={formatSilver(
                    splitResponse.result.expenses_total_silver,
                    language,
                  )}
                />
                <MetricCard
                  label={language === "es" ? "Total Gremio" : "Guild Total"}
                  value={formatSilver(
                    splitResponse.result.total_guild_silver,
                    language,
                  )}
                  accent="amber"
                />
                <MetricCard
                  label={language === "es" ? "Pagos Fijos" : "Fixed Pays"}
                  value={formatSilver(
                    splitResponse.result.fixed_pay_total_silver,
                    language,
                  )}
                />
                <MetricCard
                  label={
                    language === "es" ? "Total Jugadores" : "Players Total"
                  }
                  value={formatSilver(
                    splitResponse.result.total_players_payout_silver,
                    language,
                  )}
                  accent="emerald"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{t.conservationOk}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await copyToClipboard(splitResponse.discord_markdown);
                      onNotify(t.copied);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" />
                    {t.copyDiscord}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        splitResponse.csv,
                        "whiteledger-split.csv",
                        "text/csv",
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    {t.exportCsv}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        splitResponse.json,
                        "whiteledger-split.json",
                        "application/json",
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.exportJson}
                  </button>
                </div>
              </div>

              {/* Payout Breakdown Table */}
              <div className="overflow-x-auto rounded-lg border border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-950 text-[11px] uppercase tracking-wider text-zinc-500">
                    <tr>
                      <th className="px-3 py-2">
                        {language === "es" ? "Jugador" : "Player"}
                      </th>
                      <th className="px-3 py-2">
                        {language === "es" ? "Rol" : "Role"}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {language === "es" ? "Base" : "Base"}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {language === "es" ? "Bono multas" : "Fine Bonus"}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {language === "es" ? "Multa" : "Fine"}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {language === "es" ? "Pago Neto" : "Net Payout"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70 bg-zinc-950/40">
                    {splitResponse.result.payouts.map((p) => (
                      <tr key={p.player_name}>
                        <td className="px-3 py-2 font-medium text-zinc-100">
                          {p.player_name}
                        </td>
                        <td className="px-3 py-2 text-zinc-400">
                          {p.role}{" "}
                          <span className="text-[11px] text-zinc-500">
                            {p.is_fixed_pay
                              ? "(FIJO)"
                              : `(${(p.weight_bps / 10_000).toFixed(2)}x · ${p.minutes_played}m)`}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-zinc-300">
                          {formatSilver(p.base_payout_silver, language)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-sky-300">
                          {p.fine_bonus_silver > 0
                            ? `+${formatSilver(p.fine_bonus_silver, language)}`
                            : "—"}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-rose-300">
                          {p.fines_applied_silver > 0
                            ? `-${formatSilver(p.fines_applied_silver, language)}`
                            : "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums text-emerald-300">
                          {formatSilver(p.net_payout_silver, language)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Discord Markdown Preview */}
              <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
                {splitResponse.discord_markdown}
              </pre>
            </div>
          )}

          {/* Recent Saved Splits */}
          {splitHistory.length > 0 && (
            <div className="mt-5 border-t border-zinc-800 pt-4">
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                {t.recentSplits}
              </h4>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {splitHistory.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-zinc-200">
                        {rec.title}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {rec.created_at.slice(0, 16).replace("T", " ")} UTC ·{" "}
                        {formatSilver(rec.net_distributable_silver, language)}{" "}
                        silver
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(rec.discord_markdown);
                        onNotify(t.copied);
                      }}
                      className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:text-amber-300"
                    >
                      Discord
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function MetricCard({
  label,
  value,
  accent = "default",
}: {
  label: string;
  value: string;
  accent?: "default" | "amber" | "emerald";
}) {
  const valueClass =
    accent === "amber"
      ? "text-amber-300"
      : accent === "emerald"
        ? "text-emerald-300"
        : "text-zinc-100";
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 px-3 py-2.5">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className={`mt-1 text-base font-semibold tabular-nums ${valueClass}`}>
        {value}
      </div>
    </div>
  );
}
