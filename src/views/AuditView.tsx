import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Clock,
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
import { KpiCard, PageHeader, Panel, SubTabBar } from "../components/ui";
import { activityLabel, formatSilver, TEXT } from "../lib/i18n";
import { api, copyToClipboard, downloadTextFile } from "../lib/tauri";
import type {
  ActivityProfile,
  AuditItemRecord,
  AuditItemStatus,
  AuditReport,
  ChestParseResult,
  ChestTimeFilter,
  DeathLossEntry,
  GuildProfile,
  Language,
  ManualResolution,
  SplitTransferPayload,
} from "../types/pandora";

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

type AuditSubTab = "import" | "results";
type TimePreset = "2h" | "4h" | "8h" | "all" | "manual";

const ACTIVITIES: ActivityProfile[] = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
];

const DEMO_CHEST_LOG = `Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad
2026-03-13 21:40:00\tJugadorAyer\tBolsa del anciano\t0\t1\t3
2026-03-14 20:45:00\tCallerRex\tEspada tallada del anciano\t2\t3\t1
2026-03-14 20:46:12\tTankIron\tBolsa del anciano\t1\t2\t2
2026-03-14 20:47:05\tDpsZed\tArco largo del anciano\t3\t2\t1
2026-03-14 20:47:40\tDpsZed\tArco largo del anciano\t3\t2\t-1`;

const DEMO_CALLER_1 = `timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name;estimated_value
2026-03-14T20:15:00Z;P;Guild;CallerRex;T8_2H_CLEAVER_HELL@2;Espada tallada del anciano;1;;;WorldBoss;2450000
2026-03-14T20:16:00Z;P;Guild;TankIron;T8_BAG@1;Bolsa del anciano;2;;;WorldBoss;380000
2026-03-14T20:18:00Z;P;Guild;HealLuna;T8_MAIN_CURSEDSTAFF_AVALON@1;Invocador de sombras del anciano;1;;;WorldBoss;1850000
2026-03-14T20:20:00Z;P;Guild;DpsZed;T8_2H_LONGBOW@3;Arco largo del anciano;1;;;WorldBoss;3200000`;

const DEMO_CALLER_2 = `timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name;estimated_value
2026-03-14T20:15:02Z;P;Guild;CallerRex;T8_2H_CLEAVER_HELL@2;Espada tallada del anciano;1;;;WorldBoss;2450000`;

export function AuditView({
  language,
  activeProfile,
  onSendToSplits,
  onNotify,
}: AuditViewProps) {
  const t = TEXT[language];
  const [subTab, setSubTab] = useState<AuditSubTab>("import");
  const [sessionTitle, setSessionTitle] = useState("WB 20:00 UTC");
  const [activity, setActivity] = useState<ActivityProfile>(
    activeProfile?.economy.default_activity ?? "world_boss",
  );
  const [rawChestLog, setRawChestLog] = useState("");
  const [timePreset, setTimePreset] = useState<TimePreset>("4h");
  const [manualSinceUtc, setManualSinceUtc] = useState("18:00");
  const [chestPreview, setChestPreview] = useState<ChestParseResult | null>(
    null,
  );
  const [showExternalLogs, setShowExternalLogs] = useState(false);
  const [callers, setCallers] = useState<CallerSlot[]>([
    { id: "c1", name: "Lista 1", raw: "" },
  ]);
  const [deathLosses, setDeathLosses] = useState<DeathLossEntry[]>([]);
  const [resolutions, setResolutions] = useState<ManualResolution[]>([]);
  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);
  const [depositedValueInput, setDepositedValueInput] = useState<string>("");
  const [auditStatusFilter, setAuditStatusFilter] = useState<
    "all" | AuditItemStatus
  >("all");
  const [auditBusy, setAuditBusy] = useState(false);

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

  useEffect(() => {
    if (!rawChestLog.trim()) {
      setChestPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      api
        .parseChestLog(rawChestLog, activeTimeFilter)
        .then(setChestPreview)
        .catch(() => setChestPreview(null));
    }, 150);
    return () => clearTimeout(timer);
  }, [rawChestLog, activeTimeFilter]);

  const computedDepositedSilver = useMemo(() => {
    if (!auditReport) return 0;
    return auditReport.items.reduce(
      (sum, item) => sum + item.quantity_deposited * item.estimated_unit_value,
      0,
    );
  }, [auditReport]);

  async function executeAudit(
    overrideResolutions?: ManualResolution[],
    overrideDeaths?: DeathLossEntry[],
    overrideChest?: string,
    overrideCallers?: CallerSlot[],
    switchToResults = true,
  ) {
    setAuditBusy(true);
    try {
      const chestSource = overrideChest ?? rawChestLog;
      const callerList = overrideCallers ?? callers;
      const chestRes = await api.parseChestLog(chestSource, activeTimeFilter);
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
      if (switchToResults) {
        setSubTab("results");
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
      setAuditBusy(false);
    }
  }

  async function loadWbDemo() {
    const nextCallers: CallerSlot[] = [
      { id: "c1", name: "Caller 1", raw: DEMO_CALLER_1 },
      { id: "c2", name: "Caller 2", raw: DEMO_CALLER_2 },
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
    setShowExternalLogs(true);
    setDeathLosses(nextDeaths);
    setResolutions([]);
    setSessionTitle("WB Lymhurst 20:00 UTC");
    setActivity("world_boss");
    await executeAudit([], nextDeaths, DEMO_CHEST_LOG, nextCallers, true);
    onNotify(
      language === "es"
        ? "Demo cargada."
        : "Demo loaded.",
    );
  }

  async function markItemResolved(item: AuditItemRecord) {
    const note =
      language === "es"
        ? "Resuelto manualmente"
        : "Manually resolved";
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
    await executeAudit(next, deathLosses, undefined, undefined, false);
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
    await executeAudit(resolutions, next, undefined, undefined, false);
  }

  async function handleExportAudit(kind: "discord" | "csv" | "json") {
    if (!auditReport) return;
    try {
      const exp = await api.exportAudit(auditReport, sessionTitle, language);
      if (kind === "discord") {
        await copyToClipboard(exp.discord_markdown);
        onNotify(t.copied);
      } else if (kind === "csv") {
        downloadTextFile(exp.csv, "pandora-audit.csv", "text/csv");
      } else {
        downloadTextFile(exp.json, "pandora-audit.json", "application/json");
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
          ? "Sesión guardada."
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

  const filledCallersCount = useMemo(
    () => callers.filter((c) => c.raw.trim().length > 0).length,
    [callers],
  );

  function statusBadge(status: AuditItemStatus) {
    switch (status) {
      case "missing":
        return (
          <span className="inline-flex items-center gap-1 rounded-md border border-[#F87171]/30 bg-[#F87171]/10 px-2 py-0.5 text-[11.5px] font-medium text-[#F87171]">
            <AlertTriangle className="h-3 w-3" />
            {t.statusMissing}
          </span>
        );
      case "deposited":
        return (
          <span className="inline-flex items-center gap-1 rounded-md border border-[#34D399]/30 bg-[#34D399]/10 px-2 py-0.5 text-[11.5px] font-medium text-[#34D399]">
            <CheckCircle2 className="h-3 w-3" />
            {t.statusDeposited}
          </span>
        );
      case "lost_on_death":
        return (
          <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#17171A] px-2 py-0.5 text-[11.5px] font-medium text-[#8E8E93]">
            <Skull className="h-3 w-3" />
            {t.statusLostOnDeath}
          </span>
        );
      case "resolved":
        return (
          <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.14] bg-[#17171A] px-2 py-0.5 text-[11.5px] font-medium text-[#FAFAFA]">
            {t.statusResolved}
          </span>
        );
    }
  }

  const filterSummary = chestPreview?.time_filter ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.auditTitle}
        actions={
          <>
            <select
              value={activity}
              onChange={(e) => setActivity(e.target.value as ActivityProfile)}
              className="wl-input rounded-lg px-3 py-2 text-[13.5px]"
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
              className="wl-input w-44 rounded-lg px-3 py-2 text-[13.5px]"
            />
            <button
              type="button"
              onClick={() => void loadWbDemo()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#8E8E93]" />
              {t.loadWbDemo}
            </button>
          </>
        }
      />

      <SubTabBar
        tabs={[
          {
            id: "import",
            label: t.auditTabImport,
            badge:
              chestPreview && chestPreview.entries.length > 0
                ? chestPreview.entries.length
                : undefined,
            badgeTone: "neutral",
          },
          {
            id: "results",
            label: t.auditTabResults,
            badge: auditReport
              ? auditReport.counts_by_status.missing > 0
                ? `${auditReport.counts_by_status.missing} ${t.statusMissing.toLowerCase()}`
                : `${auditReport.items.length}`
              : undefined,
            badgeTone:
              auditReport && auditReport.counts_by_status.missing > 0
                ? "rose"
                : "emerald",
          },
        ]}
        activeTab={subTab}
        onChange={setSubTab}
      />

      {/* TAB 1: Pegar registro */}
      {subTab === "import" && (
        <div className="space-y-4">
          <Panel className="space-y-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="text-[15px] font-semibold text-[#FAFAFA]">
                {t.chestLogLabel}
              </label>

              {chestPreview && (
                <div className="tabular-nums flex flex-wrap items-center gap-2 text-[12px] font-medium">
                  <span className="rounded-md border border-[#34D399]/25 bg-[#34D399]/10 px-2 py-0.5 text-[#34D399]">
                    +{chestPreview.total_deposits}{" "}
                    {language === "es" ? "depósitos" : "deposits"}
                  </span>
                  <span className="rounded-md border border-[#F87171]/25 bg-[#F87171]/10 px-2 py-0.5 text-[#F87171]">
                    -{chestPreview.total_withdrawals}{" "}
                    {language === "es" ? "retiros" : "withdrawals"}
                  </span>
                </div>
              )}
            </div>

            {/* Automatic UTC Time Window Presets */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-[#08080A] px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#8E8E93]">
                  <Clock className="h-3.5 w-3.5" />
                  {language === "es" ? "Rango UTC" : "UTC range"}
                </span>
                {(
                  [
                    ["2h", language === "es" ? "Últimas 2h" : "Last 2h"],
                    ["4h", language === "es" ? "Últimas 4h" : "Last 4h"],
                    ["8h", language === "es" ? "Últimas 8h" : "Last 8h"],
                    ["all", language === "es" ? "Todo" : "All"],
                    ["manual", language === "es" ? "Desde hora UTC" : "Since UTC"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTimePreset(key)}
                    className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      timePreset === key
                        ? "bg-[#FAFAFA] text-[#08080A] font-semibold"
                        : "text-[#8E8E93] hover:bg-[#17171A] hover:text-[#FAFAFA]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                {timePreset === "manual" && (
                  <input
                    value={manualSinceUtc}
                    onChange={(e) => setManualSinceUtc(e.target.value)}
                    placeholder="18:00"
                    className="wl-input tabular-nums ml-1 w-24 rounded-md px-2.5 py-1 text-[12px]"
                  />
                )}
              </div>

              {filterSummary && filterSummary.discarded_entries > 0 && (
                <span className="tabular-nums text-[12px] text-[#8E8E93]">
                  {language === "es"
                    ? `${filterSummary.discarded_entries} antiguos descartados`
                    : `${filterSummary.discarded_entries} older discarded`}
                  {filterSummary.window_start_utc
                    ? ` (< ${filterSummary.window_start_utc.slice(11, 16)} UTC)`
                    : ""}
                </span>
              )}
            </div>

            <textarea
              value={rawChestLog}
              onChange={(e) => setRawChestLog(e.target.value)}
              placeholder={t.chestLogPlaceholder}
              rows={9}
              className="wl-input code-mono w-full resize-y rounded-lg p-4 text-[13px] leading-relaxed"
            />

            {chestPreview && chestPreview.warnings.length > 0 && (
              <div className="rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-2 text-[12.5px] text-[#F87171]">
                {chestPreview.warnings[0]} ({chestPreview.warnings.length})
              </div>
            )}
          </Panel>

          {/* Optional External Loot Logs (collapsible) */}
          <Panel className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setShowExternalLogs((v) => !v)}
                className="flex items-center gap-2 text-left"
              >
                <span className="text-[14.5px] font-semibold text-[#FAFAFA]">
                  {t.multiCallerTitle}
                </span>
                {filledCallersCount > 0 && (
                  <span className="tabular-nums rounded-md border border-white/[0.1] bg-[#17171A] px-2 py-0.5 text-[11.5px] font-medium text-[#FAFAFA]">
                    {filledCallersCount}
                  </span>
                )}
                {showExternalLogs ? (
                  <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#8E8E93]" />
                )}
              </button>

              {showExternalLogs && (
                <button
                  type="button"
                  onClick={() =>
                    setCallers((prev) => [
                      ...prev,
                      {
                        id: `c-${Date.now()}`,
                        name: `Lista ${prev.length + 1}`,
                        raw: "",
                      },
                    ])
                  }
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t.addCaller}
                </button>
              )}
            </div>

            {showExternalLogs && (
              <div className="mt-4 space-y-3">
                {callers.map((slot, idx) => (
                  <div
                    key={slot.id}
                    className="rounded-lg border border-white/[0.07] bg-[#08080A] p-3.5"
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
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
                        className="wl-input w-40 rounded-lg px-2.5 py-1.5 text-[13px]"
                      />
                      <div className="flex items-center gap-2">
                        <label className="wl-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]">
                          <Upload className="h-3.5 w-3.5" />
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
                            className="p-1 text-[#8E8E93] transition-colors hover:text-[#F87171]"
                          >
                            <Trash2 className="h-4 w-4" />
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
                      placeholder={
                        language === "es"
                          ? "Pega aquí la lista de botín..."
                          : "Paste loot list here..."
                      }
                      rows={3}
                      className="wl-input code-mono w-full resize-y rounded-lg p-3 text-[12px]"
                    />
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            {auditReport && (
              <button
                type="button"
                onClick={() => setSubTab("results")}
                className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
              >
                <span>{t.auditTabResults}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              disabled={auditBusy}
              onClick={() => void executeAudit()}
              className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-5 py-2 text-[13.5px]"
            >
              <Play className="h-3.5 w-3.5" />
              {t.runAuditBtn}
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Resultados */}
      {subTab === "results" &&
        (!auditReport ? (
          <Panel className="flex flex-wrap items-center justify-between gap-4 px-5 py-5">
            <span className="text-[13.5px] text-[#8E8E93]">
              {language === "es"
                ? "Sin resultados todavía."
                : "No results yet."}
            </span>
            <button
              type="button"
              onClick={() => setSubTab("import")}
              className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
            >
              {t.auditTabImport}
            </button>
          </Panel>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiCard
                label={
                  language === "es" ? "Registros auditados" : "Audited items"
                }
                value={String(auditReport.items.length)}
                sub={`${auditReport.players.length} ${language === "es" ? "jugadores" : "players"}`}
              />
              <KpiCard
                label={
                  language === "es" ? "Valor depositado" : "Deposited value"
                }
                value={formatSilver(computedDepositedSilver, language)}
                sub={`${auditReport.counts_by_status.deposited} ${t.statusDeposited.toLowerCase()}`}
                tone="gold"
              />
              <KpiCard
                label={t.missingSilverEst}
                value={formatSilver(
                  auditReport.total_estimated_missing_silver,
                  language,
                )}
                sub={`${auditReport.counts_by_status.missing} ${t.statusMissing.toLowerCase()}`}
                tone={
                  auditReport.counts_by_status.missing > 0 ? "rose" : "neutral"
                }
              />
              <KpiCard
                label={
                  language === "es"
                    ? "Retiros sospechosos"
                    : "Suspicious withdrawals"
                }
                value={String(auditReport.suspicious_withdrawals.length)}
                sub={
                  auditReport.merge_summary.callers.length > 0
                    ? `${auditReport.merge_summary.merged_events_count} ${language === "es" ? "eventos únicos" : "unique events"}`
                    : language === "es"
                      ? "Control de cofre"
                      : "Chest integrity"
                }
                tone={
                  auditReport.suspicious_withdrawals.length > 0
                    ? "rose"
                    : "emerald"
                }
              />
            </div>

            {/* Send to Loot Split Bar */}
            <Panel className="p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="text-[13.5px] font-medium text-[#FAFAFA]">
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
                    className="wl-input tabular-nums w-44 rounded-lg px-3 py-1.5 text-[13.5px] font-semibold text-[#E2B866]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveAuditSession()}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px]"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {t.saveAuditBtn}
                  </button>
                  <button
                    type="button"
                    onClick={handleSendToSplits}
                    className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px]"
                  >
                    <span>{t.sendToSplitsBtn}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </Panel>

            {/* Anti-Rats Table */}
            <Panel className="p-5">
              {auditReport.suspicious_withdrawals.length > 0 && (
                <div className="mb-4 rounded-lg border border-[#F87171]/30 bg-[#F87171]/[0.07] p-3.5">
                  <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#F87171]">
                    <ShieldAlert className="h-4 w-4" />
                    {t.suspiciousWithdrawalsTitle}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {auditReport.suspicious_withdrawals.map((w, idx) => (
                      <span
                        key={`${w.player_name}-${w.item_name}-${idx}`}
                        className="tabular-nums rounded-md border border-[#F87171]/25 bg-[#08080A] px-2.5 py-1 text-[12px] text-[#FAFAFA]"
                      >
                        <strong className="text-[#F87171]">
                          {w.player_name}
                        </strong>
                        : {w.item_name} .{w.enchantment} (-{w.net_withdrawn})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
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
                      className={`tabular-nums rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                        auditStatusFilter === val
                          ? "bg-[#FAFAFA] text-[#08080A] font-semibold"
                          : "border border-white/[0.07] bg-[#17171A] text-[#8E8E93] hover:text-[#FAFAFA]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportAudit("discord")}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" />
                    {t.copyDiscord}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportAudit("csv")}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    {t.exportCsv}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportAudit("json")}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.exportJson}
                  </button>
                </div>
              </div>

              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-white/[0.07] text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                      <th className="py-2.5 pr-4">
                        {language === "es" ? "Jugador" : "Player"}
                      </th>
                      <th className="py-2.5 pr-4">
                        {language === "es" ? "Objeto" : "Item"}
                      </th>
                      <th className="py-2.5 pr-3 text-right">Loot</th>
                      <th className="py-2.5 pr-3 text-right">Dep.</th>
                      <th className="py-2.5 pr-3 text-right">Ret.</th>
                      <th className="py-2.5 pr-3 text-right">
                        {language === "es" ? "Falta" : "Miss"}
                      </th>
                      <th className="py-2.5 pr-4">
                        {language === "es" ? "Estado" : "Status"}
                      </th>
                      <th className="py-2.5 text-right">
                        {language === "es" ? "Acciones" : "Actions"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {filteredAuditItems.map((item) => (
                      <tr
                        key={`${item.player_name}-${item.item_key}`}
                        className="transition-colors hover:bg-[#17171A]"
                      >
                        <td className="py-2.5 pr-4 font-semibold text-[#FAFAFA]">
                          {item.player_name}
                        </td>
                        <td className="py-2.5 pr-4 text-[#FAFAFA]">
                          <span>{item.item_name}</span>
                          {item.enchantment > 0 && (
                            <span className="tabular-nums ml-1.5 rounded border border-white/[0.08] bg-[#17171A] px-1.5 py-0.5 text-[11px] text-[#8E8E93]">
                              .{item.enchantment}
                            </span>
                          )}
                          {item.notes && (
                            <div className="mt-0.5 text-[11.5px] text-[#8E8E93]">
                              {item.notes}
                            </div>
                          )}
                        </td>
                        <td className="tabular-nums py-2.5 pr-3 text-right text-[#FAFAFA]">
                          {item.quantity_looted}
                        </td>
                        <td className="tabular-nums py-2.5 pr-3 text-right font-medium text-[#34D399]">
                          {item.quantity_deposited}
                        </td>
                        <td className="tabular-nums py-2.5 pr-3 text-right text-[#8E8E93]">
                          {item.quantity_withdrawn}
                        </td>
                        <td
                          className={`tabular-nums py-2.5 pr-3 text-right font-semibold ${
                            item.quantity_missing > 0
                              ? "text-[#F87171]"
                              : "text-[#8E8E93]"
                          }`}
                        >
                          {item.quantity_missing}
                        </td>
                        <td className="py-2.5 pr-4">
                          {statusBadge(item.status)}
                        </td>
                        <td className="py-2.5 text-right">
                          {item.status === "missing" ? (
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => void markItemResolved(item)}
                                className="rounded-md border border-[#34D399]/30 bg-[#34D399]/10 px-2 py-1 text-[11.5px] font-medium text-[#34D399] transition-colors hover:bg-[#34D399]/20"
                              >
                                {t.markResolved}
                              </button>
                              <button
                                type="button"
                                onClick={() => void markItemLostOnDeath(item)}
                                className="rounded-md border border-white/[0.1] bg-[#17171A] px-2 py-1 text-[11.5px] font-medium text-[#FAFAFA] transition-colors hover:border-white/[0.2]"
                              >
                                {t.markLostDeath}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[#8E8E93]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          </div>
        ))}
    </div>
  );
}
