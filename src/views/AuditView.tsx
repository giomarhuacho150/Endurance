import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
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
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CHART_COLORS,
  ChartCard,
  DarkChartTooltip,
  EmptyChartState,
  KpiCard,
  PageHeader,
  Panel,
} from "../components/ui";
import {
  activityLabel,
  formatCompactSilver,
  formatSilver,
  TEXT,
} from "../lib/i18n";
import { api, copyToClipboard, downloadTextFile } from "../lib/tauri";
import type {
  ActivityProfile,
  AuditItemRecord,
  AuditItemStatus,
  AuditReport,
  ChestParseResult,
  DeathLossEntry,
  GuildProfile,
  Language,
  ManualResolution,
  SplitTransferPayload,
} from "../types/whiteledger";

interface CallerSlot {
  id: string;
  name: string;
  raw: string;
}

interface AuditViewProps {
  language: Language;
  activeProfile: GuildProfile | null;
  onSendToSplits: (payload: SplitTransferPayload) => void;
  onNotify: (msg: string) => void;
}

const ACTIVITIES: ActivityProfile[] = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
];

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

export function AuditView({
  language,
  activeProfile,
  onSendToSplits,
  onNotify,
}: AuditViewProps) {
  const t = TEXT[language];
  const [sessionTitle, setSessionTitle] = useState("WB 20:00 UTC");
  const [activity, setActivity] = useState<ActivityProfile>(
    activeProfile?.economy.default_activity ?? "world_boss",
  );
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

  // Live preview of Ctrl+V chest log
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

  const statusChartData = useMemo(() => {
    if (!auditReport) return [];
    const c = auditReport.counts_by_status;
    return [
      {
        key: "deposited",
        name: t.statusDeposited,
        value: c.deposited,
        color: CHART_COLORS.emerald,
      },
      {
        key: "lost_on_death",
        name: t.statusLostOnDeath,
        value: c.lost_on_death,
        color: CHART_COLORS.slate,
      },
      {
        key: "missing",
        name: t.statusMissing,
        value: c.missing,
        color: CHART_COLORS.rose,
      },
      {
        key: "resolved",
        name: t.statusResolved,
        value: c.resolved,
        color: CHART_COLORS.amber,
      },
    ].filter((d) => d.value > 0);
  }, [auditReport, t]);

  const playerSilverChartData = useMemo(() => {
    if (!auditReport) return [];
    const byPlayer = new Map<
      string,
      { player: string; deposited: number; missing: number; total: number }
    >();
    for (const item of auditReport.items) {
      const entry = byPlayer.get(item.player_name) ?? {
        player: item.player_name,
        deposited: 0,
        missing: 0,
        total: 0,
      };
      const depVal = item.quantity_deposited * item.estimated_unit_value;
      const missVal = item.estimated_missing_value;
      entry.deposited += depVal;
      entry.missing += missVal;
      entry.total += depVal + missVal;
      byPlayer.set(item.player_name, entry);
    }
    return Array.from(byPlayer.values())
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);
  }, [auditReport]);

  async function executeAudit(
    overrideResolutions?: ManualResolution[],
    overrideDeaths?: DeathLossEntry[],
    overrideChest?: string,
    overrideCallers?: CallerSlot[],
  ) {
    setAuditBusy(true);
    try {
      const chestSource = overrideChest ?? rawChestLog;
      const callerList = overrideCallers ?? callers;
      const chestRes = await api.parseChestLog(chestSource);
      setChestPreview(chestRes);

      const batches = [];
      for (const slot of callerList) {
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

  async function loadWbDemo() {
    const nextCallers: CallerSlot[] = [
      { id: "c1", name: "Caller-Alpha", raw: DEMO_CALLER_1 },
      { id: "c2", name: "Caller-Beta", raw: DEMO_CALLER_2 },
    ];
    const nextDeaths: DeathLossEntry[] = [
      {
        player: "HealLuna",
        item_id: "T8_MAIN_CURSEDSTAFF_AVALON@1",
        item_name: "Invocador de sombras del anciano",
        enchantment: 1,
        quantity: 1,
        kill_event_id: 984210,
      },
    ];
    setRawChestLog(DEMO_CHEST_LOG);
    setCallers(nextCallers);
    setDeathLosses(nextDeaths);
    setResolutions([]);
    setSessionTitle("WB Lymhurst 20:00 UTC");
    setActivity("world_boss");
    await executeAudit([], nextDeaths, DEMO_CHEST_LOG, nextCallers);
    onNotify(
      language === "es"
        ? "Demo de World Boss cargada y auditada."
        : "World Boss demo loaded and audited.",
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

  function handleSendToSplits() {
    if (!auditReport) return;
    const parsedManual = Math.max(
      0,
      Math.trunc(Number(depositedValueInput.replace(/[^0-9]/g, "")) || 0),
    );
    const depositedValue =
      parsedManual > 0 ? parsedManual : computedDepositedSilver;

    onSendToSplits({
      id: String(Date.now()),
      session_title: sessionTitle,
      activity,
      deposited_silver: depositedValue,
      players: auditReport.players.map((pl) => ({
        player_name: pl.player_name,
        missing_silver: pl.estimated_missing_silver,
      })),
    });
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
          <span className="inline-flex items-center gap-1 rounded border border-[#EF4444]/30 bg-[#EF4444]/10 px-2 py-0.5 text-[11px] font-medium text-[#EF4444]">
            <AlertTriangle className="h-3 w-3" />
            {t.statusMissing}
          </span>
        );
      case "deposited":
        return (
          <span className="inline-flex items-center gap-1 rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 text-[11px] font-medium text-[#10B981]">
            <CheckCircle2 className="h-3 w-3" />
            {t.statusDeposited}
          </span>
        );
      case "lost_on_death":
        return (
          <span className="inline-flex items-center gap-1 rounded border border-white/[0.12] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
            <Skull className="h-3 w-3 text-zinc-400" />
            {t.statusLostOnDeath}
          </span>
        );
      case "resolved":
        return (
          <span className="inline-flex items-center gap-1 rounded border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-0.5 text-[11px] font-medium text-[#F59E0B]">
            {t.statusResolved}
          </span>
        );
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.auditTitle}
        subtitle={t.auditSubtitle}
        actions={
          <>
            <select
              value={activity}
              onChange={(e) => setActivity(e.target.value as ActivityProfile)}
              className="wl-input rounded-md px-2.5 py-1.5 text-xs"
            >
              {ACTIVITIES.map((act) => (
                <option key={act} value={act}>
                  {activityLabel(act, language)}
                </option>
              ))}
            </select>
            <input
              value={sessionTitle}
              onChange={(e) => setSessionTitle(e.target.value)}
              placeholder={t.sessionTitleLabel}
              className="wl-input w-44 rounded-md px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={() => void loadWbDemo()}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#111318] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2] hover:bg-[#161922]"
            >
              <Sparkles className="h-3.5 w-3.5 text-zinc-300" />
              {t.loadWbDemo}
            </button>
          </>
        }
      />

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label={language === "es" ? "Registros auditados" : "Audited items"}
          value={String(auditReport?.items.length ?? chestPreview?.entries.length ?? 0)}
          sub={
            auditReport
              ? `${auditReport.players.length} ${language === "es" ? "jugadores" : "players"}`
              : chestPreview
                ? `+${chestPreview.total_deposits} / -${chestPreview.total_withdrawals}`
                : "—"
          }
        />
        <KpiCard
          label={language === "es" ? "Valor depositado" : "Deposited value"}
          value={
            computedDepositedSilver > 0
              ? formatSilver(computedDepositedSilver, language)
              : "0"
          }
          sub={
            auditReport
              ? `${auditReport.counts_by_status.deposited} ${t.statusDeposited.toLowerCase()}`
              : "silver"
          }
          tone="emerald"
        />
        <KpiCard
          label={t.missingSilverEst}
          value={
            auditReport
              ? formatSilver(auditReport.total_estimated_missing_silver, language)
              : "0"
          }
          sub={
            auditReport
              ? `${auditReport.counts_by_status.missing} ${t.statusMissing.toLowerCase()}`
              : "silver"
          }
          tone={
            auditReport && auditReport.counts_by_status.missing > 0
              ? "rose"
              : "neutral"
          }
        />
        <KpiCard
          label={language === "es" ? "Retiros sospechosos" : "Suspicious withdrawals"}
          value={String(auditReport?.suspicious_withdrawals.length ?? 0)}
          sub={
            auditReport && auditReport.merge_summary.callers.length > 0
              ? `${auditReport.merge_summary.merged_events_count} ${language === "es" ? "eventos únicos" : "unique events"}`
              : language === "es"
                ? "Control de cofre"
                : "Chest integrity"
          }
          tone={
            auditReport && auditReport.suspicious_withdrawals.length > 0
              ? "rose"
              : auditReport
                ? "emerald"
                : "neutral"
          }
        />
      </div>

      {/* Data Visualizations Row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <ChartCard
          title={t.chartChestStatus}
          subtitle={
            auditReport
              ? `${auditReport.items.length} ${language === "es" ? "ítems clasificados" : "classified items"}`
              : undefined
          }
          className="lg:col-span-5"
        >
          {statusChartData.length === 0 ? (
            <EmptyChartState
              message={
                language === "es"
                  ? "Ejecuta una auditoría o carga la demo WB para ver el estado del cofre."
                  : "Run an audit or load the WB demo to view chest status breakdown."
              }
            />
          ) : (
            <div className="flex flex-col items-center gap-4 sm:flex-row">
              <div className="h-44 w-44 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusChartData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={44}
                      outerRadius={68}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {statusChartData.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      content={
                        <DarkChartTooltip
                          valueFormatter={(v) =>
                            `${v} ${language === "es" ? "ítems" : "items"}`
                          }
                        />
                      }
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="w-full flex-1 space-y-2">
                {statusChartData.map((entry) => {
                  const total = auditReport?.items.length || 1;
                  const pct = Math.round((entry.value / total) * 100);
                  return (
                    <div
                      key={entry.key}
                      className="flex items-center justify-between text-xs"
                    >
                      <span className="flex items-center gap-2 text-zinc-300">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: entry.color }}
                        />
                        {entry.name}
                      </span>
                      <span className="num-mono text-zinc-400">
                        <strong className="text-zinc-100">{entry.value}</strong>{" "}
                        ({pct}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </ChartCard>

        <ChartCard
          title={t.chartSilverByPlayer}
          subtitle={
            language === "es"
              ? "Depositado (verde) vs. Faltante (rojo)"
              : "Deposited (emerald) vs. Missing (rose)"
          }
          className="lg:col-span-7"
        >
          {playerSilverChartData.length === 0 ? (
            <EmptyChartState
              message={
                language === "es"
                  ? "Incluye logs de botín con valoración para visualizar silver por jugador."
                  : "Include loot logs with silver valuation to chart value per player."
              }
            />
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={playerSilverChartData}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    horizontal={false}
                    stroke={CHART_COLORS.grid}
                  />
                  <XAxis
                    type="number"
                    tickFormatter={formatCompactSilver}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="player"
                    width={92}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: "rgba(255,255,255,0.03)" }}
                    content={
                      <DarkChartTooltip
                        valueFormatter={(v) =>
                          `${formatSilver(v, language)} silver`
                        }
                      />
                    }
                  />
                  <Bar
                    dataKey="deposited"
                    name={t.statusDeposited}
                    stackId="val"
                    fill={CHART_COLORS.emerald}
                    radius={[0, 3, 3, 0]}
                    barSize={14}
                  />
                  <Bar
                    dataKey="missing"
                    name={t.statusMissing}
                    stackId="val"
                    fill={CHART_COLORS.rose}
                    radius={[0, 3, 3, 0]}
                    barSize={14}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartCard>
      </div>

      {/* Input Section: Ctrl+V Chest Log + Multi-Caller External Logs */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel className="flex flex-col p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-zinc-200">
              {t.chestLogLabel}
            </label>
            {chestPreview && (
              <div className="num-mono flex items-center gap-1.5 text-[11px]">
                <span className="rounded border border-[#10B981]/30 bg-[#10B981]/10 px-1.5 py-0.5 text-[#10B981]">
                  +{chestPreview.total_deposits}
                </span>
                <span className="rounded border border-[#EF4444]/30 bg-[#EF4444]/10 px-1.5 py-0.5 text-[#EF4444]">
                  -{chestPreview.total_withdrawals}
                </span>
                {chestPreview.detected_language && (
                  <span className="rounded border border-white/[0.08] bg-[#090A0D] px-1.5 py-0.5 uppercase text-zinc-400">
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
            rows={7}
            className="wl-input num-mono w-full flex-1 resize-y rounded-md p-3 text-xs placeholder:text-zinc-600"
          />
          {chestPreview && chestPreview.warnings.length > 0 && (
            <div className="mt-2 rounded-md border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-1.5 text-[11px] text-[#F59E0B]">
              {chestPreview.warnings[0]} ({chestPreview.warnings.length})
            </div>
          )}
        </Panel>

        <Panel className="flex flex-col p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-zinc-200">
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
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100"
            >
              <Plus className="h-3 w-3" />
              {t.addCaller}
            </button>
          </div>

          <div className="flex-1 space-y-2.5">
            {callers.map((slot, idx) => (
              <div
                key={slot.id}
                className="rounded-md border border-white/[0.07] bg-[#090A0D] p-2.5"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <input
                    value={slot.name}
                    onChange={(e) =>
                      setCallers((prev) =>
                        prev.map((c) =>
                          c.id === slot.id ? { ...c, name: e.target.value } : c,
                        ),
                      )
                    }
                    className="wl-input w-36 rounded px-2 py-1 text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-white/[0.08] bg-[#111318] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.18]">
                      <Upload className="h-3 w-3" />
                      {t.importCsvFile}
                      <input
                        type="file"
                        accept=".csv,.txt,.tsv"
                        className="hidden"
                        onChange={(e) =>
                          handleCsvUpload(slot.id, e.target.files?.[0] ?? null)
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
                        className="text-zinc-500 transition-colors hover:text-[#EF4444]"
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
                  rows={callers.length > 1 ? 2 : 4}
                  className="wl-input num-mono w-full resize-y rounded p-2 text-[11px] placeholder:text-zinc-600"
                />
              </div>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={auditBusy}
              onClick={() => void executeAudit()}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-white disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {t.runAuditBtn}
            </button>
            {auditReport && (
              <button
                type="button"
                onClick={() => void handleSaveAuditSession()}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
              >
                <Save className="h-3.5 w-3.5" />
                {t.saveAuditBtn}
              </button>
            )}
          </div>
        </Panel>
      </div>

      {/* Results + 1-Click Send to Splits */}
      {auditReport && (
        <Panel className="p-4">
          {/* Action Bridge Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#10B981]/25 bg-[#10B981]/[0.05] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-medium text-zinc-200">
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
                className="wl-input num-mono w-40 rounded-md px-2.5 py-1.5 text-xs font-medium text-[#10B981]"
              />
              {computedDepositedSilver > 0 && (
                <span className="num-mono text-[11px] text-zinc-400">
                  {language === "es" ? "Detectado:" : "Detected:"}{" "}
                  <strong className="text-[#10B981]">
                    {formatSilver(computedDepositedSilver, language)}
                  </strong>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleSendToSplits}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-white"
            >
              <span>{t.sendToSplitsBtn}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Suspicious Withdrawals */}
          {auditReport.suspicious_withdrawals.length > 0 && (
            <div className="mt-3 rounded-md border border-[#EF4444]/30 bg-[#EF4444]/[0.06] p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-[#EF4444]">
                <ShieldAlert className="h-4 w-4" />
                {t.suspiciousWithdrawalsTitle}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {auditReport.suspicious_withdrawals.map((w, idx) => (
                  <span
                    key={`${w.player_name}-${w.item_name}-${idx}`}
                    className="num-mono rounded border border-[#EF4444]/25 bg-[#090A0D]/70 px-2 py-0.5 text-[11px] text-zinc-200"
                  >
                    <strong className="text-[#EF4444]">{w.player_name}</strong>:{" "}
                    {w.item_name} .{w.enchantment} (-{w.net_withdrawn})
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Filter Pills + Export Toolbar */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
            <div className="flex flex-wrap items-center gap-1.5">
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
                  className={`num-mono rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    auditStatusFilter === val
                      ? "bg-zinc-100 text-[#090A0D]"
                      : "border border-white/[0.07] bg-[#090A0D] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleExportAudit("discord")}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100"
              >
                <ClipboardCopy className="h-3 w-3" />
                {t.copyDiscord}
              </button>
              <button
                type="button"
                onClick={() => void handleExportAudit("csv")}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100"
              >
                <FileSpreadsheet className="h-3 w-3" />
                {t.exportCsv}
              </button>
              <button
                type="button"
                onClick={() => void handleExportAudit("json")}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100"
              >
                <Download className="h-3 w-3" />
                {t.exportJson}
              </button>
            </div>
          </div>

          {/* Items Table */}
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  <th className="py-2.5 pr-3">
                    {language === "es" ? "Jugador" : "Player"}
                  </th>
                  <th className="py-2.5 pr-3">
                    {language === "es" ? "Objeto" : "Item"}
                  </th>
                  <th className="py-2.5 pr-3 text-right">Loot</th>
                  <th className="py-2.5 pr-3 text-right">Dep.</th>
                  <th className="py-2.5 pr-3 text-right">Ret.</th>
                  <th className="py-2.5 pr-3 text-right">
                    {language === "es" ? "Falta" : "Miss"}
                  </th>
                  <th className="py-2.5 pr-3">
                    {language === "es" ? "Estado" : "Status"}
                  </th>
                  <th className="py-2.5 pr-3">Callers</th>
                  <th className="py-2.5 text-right">
                    {language === "es" ? "Acciones" : "Actions"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredAuditItems.map((item) => (
                  <tr
                    key={`${item.player_name}-${item.item_key}`}
                    className="transition-colors hover:bg-white/[0.02]"
                  >
                    <td className="py-2.5 pr-3 font-medium text-zinc-100">
                      {item.player_name}
                    </td>
                    <td className="py-2.5 pr-3 text-zinc-300">
                      <span>{item.item_name}</span>
                      {item.enchantment > 0 && (
                        <span className="num-mono ml-1.5 rounded border border-white/[0.08] bg-[#090A0D] px-1 text-[10px] text-zinc-300">
                          .{item.enchantment}
                        </span>
                      )}
                      {item.notes && (
                        <div className="text-[10px] text-zinc-500">
                          {item.notes}
                        </div>
                      )}
                    </td>
                    <td className="num-mono py-2.5 pr-3 text-right text-zinc-300">
                      {item.quantity_looted}
                    </td>
                    <td className="num-mono py-2.5 pr-3 text-right text-[#10B981]">
                      {item.quantity_deposited}
                    </td>
                    <td className="num-mono py-2.5 pr-3 text-right text-zinc-400">
                      {item.quantity_withdrawn}
                    </td>
                    <td
                      className={`num-mono py-2.5 pr-3 text-right font-semibold ${
                        item.quantity_missing > 0
                          ? "text-[#EF4444]"
                          : "text-zinc-600"
                      }`}
                    >
                      {item.quantity_missing}
                    </td>
                    <td className="py-2.5 pr-3">{statusBadge(item.status)}</td>
                    <td className="py-2.5 pr-3 text-[11px] text-zinc-500">
                      {item.caller_sources.join(", ") || "—"}
                    </td>
                    <td className="py-2.5 text-right">
                      {item.status === "missing" ? (
                        <div className="inline-flex gap-1">
                          <button
                            type="button"
                            onClick={() => void markItemResolved(item)}
                            className="rounded border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-0.5 text-[11px] text-[#F59E0B] transition-colors hover:bg-[#F59E0B]/20"
                          >
                            {t.markResolved}
                          </button>
                          <button
                            type="button"
                            onClick={() => void markItemLostOnDeath(item)}
                            className="rounded border border-white/[0.12] bg-white/[0.04] px-2 py-0.5 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.22]"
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
        </Panel>
      )}
    </div>
  );
}
