import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileSpreadsheet,
  Play,
  Plus,
  Save,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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
  FineDestination,
  GuildProfile,
  Language,
  SplitComputationResponse,
  SplitDbRecord,
  SplitExpense,
  SplitInput,
  SplitParticipantInput,
  SplitTransferPayload,
  TaxBase,
} from "../types/whiteledger";

interface SplitsViewProps {
  language: Language;
  activeProfile: GuildProfile | null;
  incomingTransfer: SplitTransferPayload | null;
  onConsumeTransfer: () => void;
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

const ROLES = ["Caller", "Tank", "Healer", "Support", "DPS", "Scout"];

export function SplitsView({
  language,
  activeProfile,
  incomingTransfer,
  onConsumeTransfer,
  onNotify,
}: SplitsViewProps) {
  const t = TEXT[language];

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
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [showMarkdown, setShowMarkdown] = useState(false);

  const buildInput = useCallback((): SplitInput => {
    return {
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
  }, [
    sessionTitle,
    activity,
    valuationKind,
    estimatedTabSilver,
    tabDiscountPct,
    closedSilver,
    expenses,
    guildTaxPct,
    taxBase,
    fineDestination,
    participants,
  ]);

  useEffect(() => {
    api
      .listSplitRecords(8)
      .then(setSplitHistory)
      .catch(() => {
        /* ignore outside Tauri */
      });
  }, []);

  // Compute an initial preview so charts are immediately populated and useful.
  useEffect(() => {
    let active = true;
    api
      .calculateSplit(buildInput(), language, false)
      .then((resp) => {
        if (active) setSplitResponse(resp);
      })
      .catch(() => {
        /* ignore if outside Tauri */
      });
    return () => {
      active = false;
    };
    // Run only once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply incoming transfer from Audit view
  useEffect(() => {
    if (!incomingTransfer) return;

    setSessionTitle(incomingTransfer.session_title);
    setActivity(incomingTransfer.activity);

    if (incomingTransfer.deposited_silver > 0) {
      if (valuationKind === "tab_discount") {
        setEstimatedTabSilver(incomingTransfer.deposited_silver);
      } else {
        setClosedSilver(incomingTransfer.deposited_silver);
      }
    }

    if (incomingTransfer.players.length > 0) {
      const fineByPlayer = new Map<string, number>();
      for (const pl of incomingTransfer.players) {
        if (pl.missing_silver > 0) {
          fineByPlayer.set(pl.player_name.toLowerCase(), pl.missing_silver);
        }
      }
      setParticipants((prev) => {
        const existingNames = new Set(
          prev.map((p) => p.player_name.toLowerCase()),
        );
        const updated = prev.map((p) => {
          const fine = fineByPlayer.get(p.player_name.toLowerCase());
          if (fine && p.fines.length === 0) {
            return {
              ...p,
              fines: [
                {
                  reason:
                    language === "es"
                      ? "Ítems faltantes auditoría"
                      : "Missing audit items",
                  amount_silver: fine,
                },
              ],
            };
          }
          return p;
        });
        const additions: SplitParticipantInput[] = [];
        for (const pl of incomingTransfer.players) {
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
                pl.missing_silver > 0
                  ? [
                      {
                        reason:
                          language === "es"
                            ? "Ítems faltantes auditoría"
                            : "Missing audit items",
                        amount_silver: pl.missing_silver,
                      },
                    ]
                  : [],
            });
          }
        }
        return [...updated, ...additions];
      });
    }

    setTransferNotice(
      incomingTransfer.deposited_silver > 0
        ? language === "es"
          ? `Importado desde Auditoría: ${formatSilver(incomingTransfer.deposited_silver, language)} silver y ${incomingTransfer.players.length} jugadores.`
          : `Imported from Audit: ${formatSilver(incomingTransfer.deposited_silver, language)} silver and ${incomingTransfer.players.length} players.`
        : language === "es"
          ? `Importados ${incomingTransfer.players.length} jugadores desde Auditoría.`
          : `Imported ${incomingTransfer.players.length} players from Audit.`,
    );
    onConsumeTransfer();
  }, [incomingTransfer, language, onConsumeTransfer, valuationKind]);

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

  async function handleCalculateSplit(saveToHistory: boolean) {
    setSplitError(null);
    try {
      const resp = await api.calculateSplit(
        buildInput(),
        language,
        saveToHistory,
      );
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

  // Distribution breakdown data (Players / Scouts / Guild Tax / Deductions)
  const distribution = useMemo(() => {
    const res = splitResponse?.result;
    if (!res) return null;

    const scoutsNet = res.payouts
      .filter((p) => p.is_fixed_pay)
      .reduce((sum, p) => sum + p.net_payout_silver, 0);
    const weightedNet = Math.max(0, res.total_players_payout_silver - scoutsNet);
    const guildTax = res.total_guild_silver;
    const deductions = res.expenses_total_silver + res.tab_discount_silver;
    const total = Math.max(1, weightedNet + scoutsNet + guildTax + deductions);

    const segments = [
      {
        key: "players",
        label: language === "es" ? "Jugadores" : "Players",
        value: weightedNet,
        pct: Math.round((weightedNet / total) * 100),
        color: CHART_COLORS.emerald,
      },
      {
        key: "scouts",
        label: "Scouts",
        value: scoutsNet,
        pct: Math.round((scoutsNet / total) * 100),
        color: CHART_COLORS.slate,
      },
      {
        key: "guild",
        label: language === "es" ? "Impuesto gremio" : "Guild tax",
        value: guildTax,
        pct: Math.round((guildTax / total) * 100),
        color: CHART_COLORS.amber,
      },
      {
        key: "deductions",
        label: language === "es" ? "Deducciones" : "Deductions",
        value: deductions,
        pct: Math.round((deductions / total) * 100),
        color: CHART_COLORS.rose,
      },
    ];

    const stackedRow = [
      {
        name: "Split",
        players: weightedNet,
        scouts: scoutsNet,
        guild: guildTax,
        deductions,
      },
    ];

    return { segments, stackedRow };
  }, [splitResponse, language]);

  const payoutBarData = useMemo(() => {
    const res = splitResponse?.result;
    if (!res) return [];
    return [...res.payouts]
      .sort((a, b) => b.net_payout_silver - a.net_payout_silver)
      .map((p) => ({
        player: p.player_name,
        net: p.net_payout_silver,
        isFixed: p.is_fixed_pay,
        role: p.role,
      }));
  }, [splitResponse]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.splitTitle}
        subtitle={t.splitSubtitle}
        actions={
          <div className="flex flex-wrap gap-1">
            {ACTIVITIES.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => applyActivityPreset(act)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  activity === act
                    ? "bg-zinc-100 text-[#090A0D]"
                    : "border border-white/[0.08] bg-[#111318] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
                }`}
              >
                {activityLabel(act, language)}
              </button>
            ))}
          </div>
        }
      />

      {transferNotice && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#10B981]/30 bg-[#10B981]/[0.07] px-3.5 py-2 text-xs text-[#10B981]">
          <span>{transferNotice}</span>
          <button
            type="button"
            onClick={() => setTransferNotice(null)}
            className="text-zinc-400 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Split KPI Strip + Visualizations */}
      {splitResponse && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <KpiCard
              label={language === "es" ? "Bruto efectivo" : "Effective gross"}
              value={formatSilver(
                splitResponse.result.effective_gross_silver,
                language,
              )}
              sub={
                splitResponse.result.tab_discount_silver > 0
                  ? `-${splitResponse.result.tab_discount_bps / 100}% tab`
                  : "silver"
              }
            />
            <KpiCard
              label={language === "es" ? "Gastos previos" : "Prior expenses"}
              value={formatSilver(
                splitResponse.result.expenses_total_silver,
                language,
              )}
              tone={
                splitResponse.result.expenses_total_silver > 0
                  ? "rose"
                  : "neutral"
              }
            />
            <KpiCard
              label={language === "es" ? "Total gremio" : "Guild total"}
              value={formatSilver(
                splitResponse.result.total_guild_silver,
                language,
              )}
              sub={`${(splitResponse.result.guild_tax_bps / 100).toFixed(1)}%`}
              tone="amber"
            />
            <KpiCard
              label={language === "es" ? "Pagos fijos" : "Fixed pays"}
              value={formatSilver(
                splitResponse.result.fixed_pay_total_silver,
                language,
              )}
              sub="Scouts"
            />
            <KpiCard
              label={language === "es" ? "Total jugadores" : "Players total"}
              value={formatSilver(
                splitResponse.result.total_players_payout_silver,
                language,
              )}
              sub={`${splitResponse.result.payouts.length} ${language === "es" ? "participantes" : "participants"}`}
              tone="emerald"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Stacked Distribution Bar */}
            <ChartCard
              title={t.chartSplitDistribution}
              subtitle={
                language === "es"
                  ? "Reparto sobre el valor bruto inicial"
                  : "Share of initial raw tab value"
              }
              className="lg:col-span-5"
            >
              {distribution ? (
                <div className="flex h-full flex-col justify-between gap-4">
                  <div className="h-14 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={distribution.stackedRow}
                        layout="vertical"
                        margin={{ top: 6, right: 4, left: 4, bottom: 6 }}
                      >
                        <XAxis type="number" hide domain={[0, "dataMax"]} />
                        <YAxis type="category" dataKey="name" hide />
                        <Tooltip
                          cursor={false}
                          content={
                            <DarkChartTooltip
                              valueFormatter={(v) =>
                                `${formatSilver(v, language)} silver`
                              }
                            />
                          }
                        />
                        <Bar
                          dataKey="players"
                          name={distribution.segments[0].label}
                          stackId="dist"
                          fill={CHART_COLORS.emerald}
                          radius={[4, 0, 0, 4]}
                          barSize={26}
                        />
                        <Bar
                          dataKey="scouts"
                          name={distribution.segments[1].label}
                          stackId="dist"
                          fill={CHART_COLORS.slate}
                          barSize={26}
                        />
                        <Bar
                          dataKey="guild"
                          name={distribution.segments[2].label}
                          stackId="dist"
                          fill={CHART_COLORS.amber}
                          barSize={26}
                        />
                        <Bar
                          dataKey="deductions"
                          name={distribution.segments[3].label}
                          stackId="dist"
                          fill={CHART_COLORS.rose}
                          radius={[0, 4, 4, 0]}
                          barSize={26}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {distribution.segments.map((seg) => (
                      <div
                        key={seg.key}
                        className="rounded-md border border-white/[0.06] bg-[#090A0D] px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="flex items-center gap-1.5 text-zinc-400">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: seg.color }}
                            />
                            {seg.label}
                          </span>
                          <span className="num-mono text-zinc-500">
                            {seg.pct}%
                          </span>
                        </div>
                        <div className="num-mono mt-1 text-xs font-medium text-zinc-100">
                          {formatSilver(seg.value, language)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <EmptyChartState message="—" />
              )}
            </ChartCard>

            {/* Net Payout Horizontal Bar Chart */}
            <ChartCard
              title={t.chartPayoutPerPlayer}
              subtitle={
                language === "es"
                  ? "Pago neto por participante (verde: ponderado · gris: pago fijo)"
                  : "Net payout per player (emerald: weighted · slate: fixed pay)"
              }
              className="lg:col-span-7"
            >
              {payoutBarData.length === 0 ? (
                <EmptyChartState
                  message={
                    language === "es"
                      ? "Calcula un split para visualizar los pagos individuales."
                      : "Calculate a split to chart individual payouts."
                  }
                />
              ) : (
                <div className="h-48 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={payoutBarData}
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
                        dataKey="net"
                        name={language === "es" ? "Pago neto" : "Net payout"}
                        radius={[0, 3, 3, 0]}
                        barSize={14}
                      >
                        {payoutBarData.map((entry) => (
                          <Cell
                            key={entry.player}
                            fill={
                              entry.isFixed
                                ? CHART_COLORS.slate
                                : CHART_COLORS.emerald
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </ChartCard>
          </div>
        </>
      )}

      {/* Configuration Form */}
      <Panel className="p-5">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              {t.sessionTitleLabel}
            </label>
            <input
              value={sessionTitle}
              onChange={(e) => setSessionTitle(e.target.value)}
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              {language === "es" ? "Modo de valoración" : "Valuation mode"}
            </label>
            <div className="flex rounded-md border border-white/[0.07] bg-[#090A0D] p-0.5">
              <button
                type="button"
                onClick={() => setValuationKind("tab_discount")}
                className={`flex-1 rounded py-1.5 text-xs font-medium transition-colors ${
                  valuationKind === "tab_discount"
                    ? "bg-[#1B1F2A] text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {t.valuationTabDiscount}
              </button>
              <button
                type="button"
                onClick={() => setValuationKind("manual_closed_price")}
                className={`flex-1 rounded py-1.5 text-xs font-medium transition-colors ${
                  valuationKind === "manual_closed_price"
                    ? "bg-[#1B1F2A] text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {t.valuationManualClosed}
              </button>
            </div>
          </div>

          {valuationKind === "tab_discount" ? (
            <>
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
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
                  className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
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
                  className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
                />
              </div>
            </>
          ) : (
            <div className="md:col-span-2">
              <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                {t.closedSilver}
              </label>
              <input
                type="number"
                min={0}
                step={100000}
                value={closedSilver}
                onChange={(e) => setClosedSilver(Number(e.target.value) || 0)}
                className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
              />
            </div>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              {t.guildTaxPct}
            </label>
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={guildTaxPct}
              onChange={(e) => setGuildTaxPct(Number(e.target.value) || 0)}
              className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              {t.taxBaseLabel}
            </label>
            <select
              value={taxBase}
              onChange={(e) => setTaxBase(e.target.value as TaxBase)}
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            >
              <option value="after_expenses">{t.taxAfterExpenses}</option>
              <option value="effective_gross">{t.taxEffectiveGross}</option>
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              {t.fineDestLabel}
            </label>
            <select
              value={fineDestination}
              onChange={(e) =>
                setFineDestination(e.target.value as FineDestination)
              }
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            >
              <option value="guild_fund">{t.fineDestGuild}</option>
              <option value="redistribute_to_party">{t.fineDestParty}</option>
            </select>
          </div>
        </div>

        {/* Prior Expenses */}
        <div className="mt-4 rounded-md border border-white/[0.07] bg-[#090A0D] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium text-zinc-400">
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
              className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#111318] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.2]"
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
                  className="wl-input min-w-44 flex-1 rounded px-2.5 py-1.5 text-xs"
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
                  className="wl-input num-mono w-36 rounded px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() =>
                    setExpenses((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="p-1 text-zinc-500 transition-colors hover:text-[#EF4444]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Participants Table */}
        <div className="mt-5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-zinc-200">
              {t.participantsTitle}{" "}
              <span className="num-mono text-zinc-500">
                ({participants.length})
              </span>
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
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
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
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {t.addParticipant}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-md border border-white/[0.07]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#090A0D] text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-3 py-2">
                    {language === "es" ? "Jugador" : "Player"}
                  </th>
                  <th className="px-2 py-2">
                    {language === "es" ? "Rol" : "Role"}
                  </th>
                  <th className="px-2 py-2">
                    {language === "es" ? "Modalidad" : "Pay mode"}
                  </th>
                  <th className="px-2 py-2">
                    {language === "es" ? "Peso / Fijo" : "Weight / Fixed"}
                  </th>
                  <th className="px-2 py-2">
                    {language === "es" ? "Minutos" : "Minutes"}
                  </th>
                  <th className="px-2 py-2">
                    {language === "es" ? "Multa" : "Fine"}
                  </th>
                  <th className="px-2 py-2">
                    {language === "es" ? "Motivo" : "Reason"}
                  </th>
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {participants.map((p, idx) => {
                  const firstFine = p.fines[0] ?? {
                    reason: "",
                    amount_silver: 0,
                  };
                  return (
                    <tr key={idx} className="hover:bg-white/[0.015]">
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
                          className="wl-input w-32 rounded px-2 py-1 text-xs"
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
                          className="wl-input rounded px-2 py-1 text-xs"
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
                          className="wl-input rounded px-2 py-1 text-xs"
                        >
                          <option value="weighted_share">
                            {language === "es" ? "Ponderado" : "Weighted"}
                          </option>
                          <option value="fixed_pay">
                            {language === "es" ? "Pago fijo" : "Fixed pay"}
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
                            className="wl-input num-mono w-28 rounded px-2 py-1 text-xs text-zinc-200"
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
                                          weight_bps: Math.round(mult * 10_000),
                                        },
                                      }
                                    : item,
                                ),
                              );
                            }}
                            className="wl-input num-mono w-20 rounded px-2 py-1 text-xs"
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
                            className="wl-input num-mono w-16 rounded px-2 py-1 text-xs"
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
                          className={`wl-input num-mono w-28 rounded px-2 py-1 text-xs ${
                            firstFine.amount_silver > 0
                              ? "text-[#EF4444]"
                              : "text-zinc-300"
                          }`}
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
                          className="wl-input w-32 rounded px-2 py-1 text-xs"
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
                          className="text-zinc-500 transition-colors hover:text-[#EF4444]"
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

        {/* Calculate Buttons */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCalculateSplit(false)}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-white"
          >
            <Play className="h-3.5 w-3.5" />
            {t.calculateSplitBtn}
          </button>
          <button
            type="button"
            onClick={() => void handleCalculateSplit(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#090A0D] px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
          >
            <Save className="h-3.5 w-3.5" />
            {t.saveSplitBtn}
          </button>
        </div>

        {splitError && (
          <div className="mt-3 rounded-md border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#EF4444]">
            {splitError}
          </div>
        )}
      </Panel>

      {/* Payout Breakdown + Export */}
      {splitResponse && (
        <Panel className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
            <div className="inline-flex items-center gap-1.5 text-xs text-[#10B981]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{t.conservationOk}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  await copyToClipboard(splitResponse.discord_markdown);
                  onNotify(t.copied);
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-[#090A0D] transition-colors hover:bg-white"
              >
                <ClipboardCopy className="h-3 w-3" />
                {t.copyDiscord}
              </button>
              <button
                type="button"
                onClick={() => setShowMarkdown((v) => !v)}
                className="rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-white/[0.2]"
              >
                {showMarkdown
                  ? language === "es"
                    ? "Ocultar vista Discord"
                    : "Hide Discord preview"
                  : language === "es"
                    ? "Ver Discord"
                    : "Preview Discord"}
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
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-white/[0.2]"
              >
                <FileSpreadsheet className="h-3 w-3" />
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
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-white/[0.2]"
              >
                <Download className="h-3 w-3" />
                {t.exportJson}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  <th className="py-2 pr-3">
                    {language === "es" ? "Jugador" : "Player"}
                  </th>
                  <th className="py-2 pr-3">
                    {language === "es" ? "Rol" : "Role"}
                  </th>
                  <th className="py-2 pr-3 text-right">Base</th>
                  <th className="py-2 pr-3 text-right">
                    {language === "es" ? "Bono multas" : "Fine bonus"}
                  </th>
                  <th className="py-2 pr-3 text-right">
                    {language === "es" ? "Multa" : "Fine"}
                  </th>
                  <th className="py-2 text-right">
                    {language === "es" ? "Pago neto" : "Net payout"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {splitResponse.result.payouts.map((p) => (
                  <tr key={p.player_name} className="hover:bg-white/[0.02]">
                    <td className="py-2 pr-3 font-medium text-zinc-100">
                      {p.player_name}
                    </td>
                    <td className="py-2 pr-3 text-zinc-400">
                      {p.role}{" "}
                      <span className="num-mono text-[11px] text-zinc-500">
                        {p.is_fixed_pay
                          ? "(FIXED)"
                          : `(${(p.weight_bps / 10_000).toFixed(2)}x · ${p.minutes_played}m)`}
                      </span>
                    </td>
                    <td className="num-mono py-2 pr-3 text-right text-zinc-300">
                      {formatSilver(p.base_payout_silver, language)}
                    </td>
                    <td className="num-mono py-2 pr-3 text-right text-zinc-300">
                      {p.fine_bonus_silver > 0
                        ? `+${formatSilver(p.fine_bonus_silver, language)}`
                        : "—"}
                    </td>
                    <td className="num-mono py-2 pr-3 text-right text-[#EF4444]">
                      {p.fines_applied_silver > 0
                        ? `-${formatSilver(p.fines_applied_silver, language)}`
                        : "—"}
                    </td>
                    <td className="num-mono py-2 text-right font-semibold text-[#10B981]">
                      {formatSilver(p.net_payout_silver, language)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {showMarkdown && (
            <pre className="num-mono mt-4 overflow-x-auto rounded-md border border-white/[0.07] bg-[#090A0D] p-3 text-[11px] text-zinc-300">
              {splitResponse.discord_markdown}
            </pre>
          )}
        </Panel>
      )}

      {/* Recent Saved Splits */}
      {splitHistory.length > 0 && (
        <Panel className="p-4">
          <h4 className="mb-3 text-xs font-medium text-zinc-300">
            {t.recentSplits}
          </h4>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {splitHistory.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between rounded-md border border-white/[0.07] bg-[#090A0D] px-3 py-2 text-xs transition-colors hover:border-white/[0.14]"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-zinc-200">
                    {rec.title}
                  </div>
                  <div className="num-mono mt-0.5 text-[11px] text-zinc-500">
                    {rec.created_at.slice(0, 16).replace("T", " ")} UTC ·{" "}
                    <span className="text-[#10B981]">
                      {formatSilver(rec.net_distributable_silver, language)}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await copyToClipboard(rec.discord_markdown);
                    onNotify(t.copied);
                  }}
                  className="shrink-0 rounded border border-white/[0.1] bg-[#111318] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100"
                >
                  Discord
                </button>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
