import { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { KpiCard, PageHeader, Panel, SubTabBar } from "../components/ui";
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
} from "../types/pandora";

interface SplitsViewProps {
  language: Language;
  activeProfile: GuildProfile | null;
  incomingTransfer: SplitTransferPayload | null;
  onConsumeTransfer: () => void;
  onSplitsChanged?: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type SplitsSubTab = "setup" | "results";

const ACTIVITIES: ActivityProfile[] = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
];

const ROLES = ["Shotcaller", "Tank", "Healer", "Support", "DPS", "Scout"];

const ROLE_ICON_ITEM: Record<string, string> = {
  Shotcaller: "T8_2H_MACE_MORGANA",
  Caller: "T8_2H_MACE_MORGANA",
  Tank: "T8_MAIN_MACE_HELL",
  Healer: "T8_2H_HOLYSTAFF_HELL",
  Support: "T8_2H_ENIGMATICORB_MORGANA",
  DPS: "T8_2H_CLEAVER_HELL",
  Scout: "T8_SHOES_LEATHER_SET3",
};

export function SplitsView({
  language,
  activeProfile,
  incomingTransfer,
  onConsumeTransfer,
  onSplitsChanged,
  onNotify,
}: SplitsViewProps) {
  const t = TEXT[language];
  const [subTab, setSubTab] = useState<SplitsSubTab>("setup");

  const [sessionTitle, setSessionTitle] = useState("WB 20:00 UTC");
  const [activity, setActivity] = useState<ActivityProfile>(
    activeProfile?.economy.default_activity ?? "world_boss",
  );
  const [totalLootSilver, setTotalLootSilver] = useState<number>(40_000_000);
  const [useTabDiscount, setUseTabDiscount] = useState(false);
  const [tabDiscountPct, setTabDiscountPct] = useState<number>(
    (activeProfile?.economy.tab_discount_bps ?? 2000) / 100,
  );
  const [showAdvancedValuation, setShowAdvancedValuation] = useState(false);

  const [guildTaxPct, setGuildTaxPct] = useState<number>(
    (activeProfile?.economy.default_guild_tax_bps ?? 1000) / 100,
  );
  const [taxBase, setTaxBase] = useState<TaxBase>("after_expenses");
  const [fineDestination, setFineDestination] = useState<FineDestination>(
    activeProfile?.economy.default_fine_destination ?? "guild_fund",
  );
  const [expenses, setExpenses] = useState<SplitExpense[]>([
    {
      label: language === "es" ? "Reparación del banco" : "Bank repair",
      amount_silver: 1_500_000,
      reimburse_to: null,
    },
  ]);
  const [participants, setParticipants] = useState<SplitParticipantInput[]>([
    {
      player_name: "ScoutEye",
      role: "Scout",
      pay_mode: {
        kind: "fixed_pay",
        amount_silver:
          activeProfile?.economy.default_scout_fixed_pay ?? 1_500_000,
      },
      fines: [],
    },
    {
      player_name: "TankIron",
      role: "Tank",
      pay_mode: {
        kind: "weighted_share",
        weight_bps: 10_000,
        minutes_played: 60,
      },
      fines: [],
    },
    {
      player_name: "HealLuna",
      role: "Healer",
      pay_mode: {
        kind: "weighted_share",
        weight_bps: 10_000,
        minutes_played: 60,
      },
      fines: [],
    },
    {
      player_name: "DpsZed",
      role: "DPS",
      pay_mode: {
        kind: "weighted_share",
        weight_bps: 10_000,
        minutes_played: 60,
      },
      fines: [],
    },
  ]);

  const [splitResponse, setSplitResponse] =
    useState<SplitComputationResponse | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [splitHistory, setSplitHistory] = useState<SplitDbRecord[]>([]);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [showMarkdown, setShowMarkdown] = useState(false);

  const buildInput = useCallback((): SplitInput => {
    const cleanTotal = Math.max(0, Math.trunc(totalLootSilver));
    return {
      session_title: sessionTitle,
      activity,
      valuation: useTabDiscount
        ? {
            mode: "tab_discount",
            estimated_tab_silver: cleanTotal,
            discount_bps: Math.min(
              10_000,
              Math.max(0, Math.round(tabDiscountPct * 100)),
            ),
          }
        : {
            mode: "manual_closed_price",
            closed_silver: cleanTotal,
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
    totalLootSilver,
    useTabDiscount,
    tabDiscountPct,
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!incomingTransfer) return;

    setSessionTitle(incomingTransfer.session_title);
    setActivity(incomingTransfer.activity);
    setSubTab("setup");

    if (incomingTransfer.deposited_silver > 0) {
      setTotalLootSilver(incomingTransfer.deposited_silver);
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
                      ? "Ítems faltantes cofre"
                      : "Missing chest items",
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
                            ? "Ítems faltantes cofre"
                            : "Missing chest items",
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
          ? `Importado desde Cofre: ${formatSilver(incomingTransfer.deposited_silver, language)} silver y ${incomingTransfer.players.length} jugadores.`
          : `Imported from Chest: ${formatSilver(incomingTransfer.deposited_silver, language)} silver and ${incomingTransfer.players.length} players.`
        : language === "es"
          ? `Importados ${incomingTransfer.players.length} jugadores desde Cofre.`
          : `Imported ${incomingTransfer.players.length} players from Chest.`,
    );
    onConsumeTransfer();
  }, [incomingTransfer, language, onConsumeTransfer]);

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
      setSubTab("results");
      if (saveToHistory) {
        const latest = await api.listSplitRecords(8);
        setSplitHistory(latest);
        if (onSplitsChanged) {
          await onSplitsChanged();
        }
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

  const totalExpenses = expenses.reduce(
    (sum, e) => sum + Math.max(0, Math.trunc(e.amount_silver || 0)),
    0,
  );
  const netBeforeTaxPreview = Math.max(0, totalLootSilver - totalExpenses);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.splitTitle}
        actions={
          <div className="flex flex-wrap gap-1.5">
            {ACTIVITIES.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => applyActivityPreset(act)}
                className={`rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                  activity === act
                    ? "bg-[#FAFAFA] text-[#08080A] font-semibold"
                    : "border border-white/[0.07] bg-[#111113] text-[#8E8E93] hover:bg-[#17171A] hover:text-[#FAFAFA]"
                }`}
              >
                {activityLabel(act, language)}
              </button>
            ))}
          </div>
        }
      />

      {transferNotice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/30 bg-[#34D399]/[0.08] px-4 py-3 text-[13.5px] text-[#34D399]">
          <span>{transferNotice}</span>
          <button
            type="button"
            onClick={() => setTransferNotice(null)}
            className="text-[#8E8E93] hover:text-[#FAFAFA]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <SubTabBar
        tabs={[
          {
            id: "setup",
            label: t.splitsTabSetup,
            badge: participants.length,
            badgeTone: "neutral",
          },
          {
            id: "results",
            label: t.splitsTabResults,
            badge: splitResponse
              ? formatCompactSilver(
                  splitResponse.result.total_players_payout_silver,
                )
              : undefined,
            badgeTone: "gold",
          },
        ]}
        activeTab={subTab}
        onChange={setSubTab}
      />

      {/* TAB 1: Configuración */}
      {subTab === "setup" && (
        <div className="space-y-5">
          {/* Primary Pool Panel: Total Value - Bank Repair */}
          <Panel className="space-y-4 p-5 sm:p-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                  {t.sessionTitleLabel}
                </label>
                <input
                  value={sessionTitle}
                  onChange={(e) => setSessionTitle(e.target.value)}
                  className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                  {language === "es"
                    ? "Valor total del botín (silver)"
                    : "Total loot value (silver)"}
                </label>
                <input
                  type="number"
                  min={0}
                  step={100000}
                  value={totalLootSilver}
                  onChange={(e) =>
                    setTotalLootSilver(Number(e.target.value) || 0)
                  }
                  className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[14px] font-semibold text-[#E2B866]"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                  {t.guildTaxPct}
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={guildTaxPct}
                  onChange={(e) => setGuildTaxPct(Number(e.target.value) || 0)}
                  className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13.5px]"
                />
              </div>
            </div>

            {/* Prior Expenses (Bank Repair / Maps / Food) */}
            <div className="rounded-lg border border-white/[0.07] bg-[#08080A] p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="text-[12px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                    {t.priorExpenses}
                  </span>
                  <span className="tabular-nums text-[12px] text-[#8E8E93]">
                    {language === "es" ? "Neto tras gastos:" : "After expenses:"}{" "}
                    <strong className="text-[#E2B866]">
                      {formatSilver(netBeforeTaxPreview, language)}
                    </strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setExpenses((prev) => [
                      ...prev,
                      { label: "", amount_silver: 0, reimburse_to: null },
                    ])
                  }
                  className="wl-btn-secondary inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t.addExpense}
                </button>
              </div>
              {expenses.length > 0 && (
                <div className="space-y-2">
                  {expenses.map((exp, idx) => (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <input
                        value={exp.label}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, label: e.target.value }
                                : item,
                            ),
                          )
                        }
                        placeholder={language === "es" ? "Concepto" : "Label"}
                        className="wl-input min-w-44 flex-1 rounded-lg px-3 py-1.5 text-[13px]"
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
                        className="wl-input tabular-nums w-36 rounded-lg px-3 py-1.5 text-[13px]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setExpenses((prev) =>
                            prev.filter((_, i) => i !== idx),
                          )
                        }
                        className="p-1 text-[#8E8E93] transition-colors hover:text-[#F87171]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Secondary / Collapsible Tab Discount & Tax Options */}
            <div className="border-t border-white/[0.07] pt-3">
              <button
                type="button"
                onClick={() => setShowAdvancedValuation((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#8E8E93] transition-colors hover:text-[#FAFAFA]"
              >
                {showAdvancedValuation ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                <span>
                  {language === "es"
                    ? "Opciones avanzadas"
                    : "Advanced options"}
                </span>
                {useTabDiscount && (
                  <span className="tabular-nums rounded border border-white/[0.1] bg-[#17171A] px-1.5 py-0.5 text-[11px] text-[#FAFAFA]">
                    -{tabDiscountPct}% tab
                  </span>
                )}
              </button>

              {showAdvancedValuation && (
                <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-4">
                  <div className="flex items-end">
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.07] bg-[#17171A] px-3 py-2 text-[13px] text-[#FAFAFA]">
                      <input
                        type="checkbox"
                        checked={useTabDiscount}
                        onChange={(e) => setUseTabDiscount(e.target.checked)}
                        className="accent-white"
                      />
                      <span>{t.valuationTabDiscount}</span>
                    </label>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                      {t.tabDiscountPct}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      disabled={!useTabDiscount}
                      value={tabDiscountPct}
                      onChange={(e) =>
                        setTabDiscountPct(Number(e.target.value) || 0)
                      }
                      className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13px]"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                      {t.taxBaseLabel}
                    </label>
                    <select
                      value={taxBase}
                      onChange={(e) => setTaxBase(e.target.value as TaxBase)}
                      className="wl-input w-full rounded-lg px-3 py-2 text-[13px]"
                    >
                      <option value="after_expenses">
                        {t.taxAfterExpenses}
                      </option>
                      <option value="effective_gross">
                        {t.taxEffectiveGross}
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                      {t.fineDestLabel}
                    </label>
                    <select
                      value={fineDestination}
                      onChange={(e) =>
                        setFineDestination(e.target.value as FineDestination)
                      }
                      className="wl-input w-full rounded-lg px-3 py-2 text-[13px]"
                    >
                      <option value="guild_fund">{t.fineDestGuild}</option>
                      <option value="redistribute_to_party">
                        {t.fineDestParty}
                      </option>
                    </select>
                  </div>
                </div>
              )}
            </div>
          </Panel>

          {/* Party Table with Role Weapon Icons */}
          <Panel className="p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-[15.5px] font-semibold text-[#FAFAFA]">
                {t.participantsTitle}{" "}
                <span className="tabular-nums text-[13px] font-normal text-[#8E8E93]">
                  ({participants.length})
                </span>
              </h3>
              <div className="flex flex-wrap items-center gap-2">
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
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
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
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  {t.addParticipant}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-white/[0.07]">
              <table className="w-full text-left text-[13px]">
                <thead className="bg-[#17171A] text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                  <tr>
                    <th className="px-3 py-2.5">
                      {language === "es" ? "Jugador" : "Player"}
                    </th>
                    <th className="px-2 py-2.5">
                      {language === "es" ? "Rol" : "Role"}
                    </th>
                    <th className="px-2 py-2.5">
                      {language === "es" ? "Modalidad" : "Mode"}
                    </th>
                    <th className="px-2 py-2.5">
                      {language === "es" ? "Peso / Fijo" : "Weight / Fixed"}
                    </th>
                    <th className="px-2 py-2.5">Min.</th>
                    <th className="px-2 py-2.5">
                      {language === "es" ? "Multa" : "Fine"}
                    </th>
                    <th className="px-2 py-2.5">
                      {language === "es" ? "Motivo" : "Reason"}
                    </th>
                    <th className="px-2 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {participants.map((p, idx) => {
                    const firstFine = p.fines[0] ?? {
                      reason: "",
                      amount_silver: 0,
                    };
                    const iconId = ROLE_ICON_ITEM[p.role] ?? "T8_2H_CLEAVER_HELL";
                    return (
                      <tr key={idx} className="hover:bg-[#17171A]/60">
                        <td className="px-2.5 py-2">
                          <div className="flex items-center gap-2">
                            <AlbionItemIcon
                              itemId={iconId}
                              size={28}
                              alt={p.role}
                            />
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
                              className="wl-input w-32 rounded-lg px-2.5 py-1.5 text-[13px]"
                            />
                          </div>
                        </td>
                        <td className="px-2 py-2">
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
                            className="wl-input rounded-lg px-2 py-1.5 text-[13px]"
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2">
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
                            className="wl-input rounded-lg px-2 py-1.5 text-[13px]"
                          >
                            <option value="weighted_share">
                              {language === "es" ? "Ponderado" : "Weighted"}
                            </option>
                            <option value="fixed_pay">
                              {language === "es" ? "Pago fijo" : "Fixed pay"}
                            </option>
                          </select>
                        </td>
                        <td className="px-2 py-2">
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
                              className="wl-input tabular-nums w-28 rounded-lg px-2.5 py-1.5 text-[13px]"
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
                              className="wl-input tabular-nums w-20 rounded-lg px-2.5 py-1.5 text-[13px]"
                            />
                          )}
                        </td>
                        <td className="px-2 py-2">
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
                              className="wl-input tabular-nums w-16 rounded-lg px-2 py-1.5 text-[13px]"
                            />
                          ) : (
                            <span className="text-[#8E8E93]">—</span>
                          )}
                        </td>
                        <td className="px-2 py-2">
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
                            className={`wl-input tabular-nums w-28 rounded-lg px-2.5 py-1.5 text-[13px] ${
                              firstFine.amount_silver > 0
                                ? "!text-[#F87171]"
                                : ""
                            }`}
                          />
                        </td>
                        <td className="px-2 py-2">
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
                            className="wl-input w-32 rounded-lg px-2.5 py-1.5 text-[13px]"
                          />
                        </td>
                        <td className="px-2 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setParticipants((prev) =>
                                prev.filter((_, i) => i !== idx),
                              )
                            }
                            className="p-1 text-[#8E8E93] transition-colors hover:text-[#F87171]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {splitError && (
              <div className="mt-4 rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 px-4 py-2.5 text-[13px] text-[#F87171]">
                {splitError}
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleCalculateSplit(false)}
                  className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <Play className="h-3.5 w-3.5" />
                  {t.calculateSplitBtn}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCalculateSplit(true)}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <Save className="h-3.5 w-3.5" />
                  {t.saveSplitBtn}
                </button>
              </div>

              {splitResponse && (
                <button
                  type="button"
                  onClick={() => setSubTab("results")}
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-[#8E8E93] hover:text-[#FAFAFA]"
                >
                  <span>{t.splitsTabResults}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </Panel>
        </div>
      )}

      {/* TAB 2: Reparto */}
      {subTab === "results" &&
        (!splitResponse ? (
          <Panel className="flex items-center justify-between gap-4 px-5 py-5">
            <span className="text-[13.5px] text-[#8E8E93]">
              {language === "es"
                ? "Sin reparto todavía."
                : "No split yet."}
            </span>
            <button
              type="button"
              onClick={() => setSubTab("setup")}
              className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
            >
              {t.splitsTabSetup}
            </button>
          </Panel>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <KpiCard
                label={
                  language === "es" ? "Bruto efectivo" : "Effective gross"
                }
                value={formatSilver(
                  splitResponse.result.effective_gross_silver,
                  language,
                )}
                sub={
                  splitResponse.result.tab_discount_silver > 0
                    ? `-${splitResponse.result.tab_discount_bps / 100}% tab`
                    : "silver"
                }
                tone="gold"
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
                tone="gold"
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
                tone="gold"
              />
            </div>

            <Panel className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
                <div className="inline-flex items-center gap-2 text-[13px] font-medium text-[#34D399]">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{t.conservationOk}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await copyToClipboard(splitResponse.discord_markdown);
                      onNotify(t.copied);
                    }}
                    className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px]"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" />
                    {t.copyDiscord}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMarkdown((v) => !v)}
                    className="wl-btn-secondary rounded-lg px-3 py-1.5 text-[12.5px]"
                  >
                    {showMarkdown
                      ? language === "es"
                        ? "Ocultar"
                        : "Hide"
                      : "Discord"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        splitResponse.csv,
                        "pandora-split.csv",
                        "text/csv",
                      )
                    }
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    {t.exportCsv}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        splitResponse.json,
                        "pandora-split.json",
                        "application/json",
                      )
                    }
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.exportJson}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-white/[0.07] text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                      <th className="py-2.5 pr-4">
                        {language === "es" ? "Jugador" : "Player"}
                      </th>
                      <th className="py-2.5 pr-4">
                        {language === "es" ? "Rol" : "Role"}
                      </th>
                      <th className="py-2.5 pr-4 text-right">Base</th>
                      <th className="py-2.5 pr-4 text-right">
                        {language === "es" ? "Bono multas" : "Fine bonus"}
                      </th>
                      <th className="py-2.5 pr-4 text-right">
                        {language === "es" ? "Multa" : "Fine"}
                      </th>
                      <th className="py-2.5 text-right">
                        {language === "es" ? "Pago neto" : "Net payout"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {splitResponse.result.payouts.map((p) => (
                      <tr
                        key={p.player_name}
                        className="transition-colors hover:bg-[#17171A]"
                      >
                        <td className="py-2.5 pr-4">
                          <div className="flex items-center gap-2.5">
                            <AlbionItemIcon
                              itemId={
                                ROLE_ICON_ITEM[p.role] ?? "T8_2H_CLEAVER_HELL"
                              }
                              size={26}
                              alt={p.role}
                            />
                            <span className="font-semibold text-[#FAFAFA]">
                              {p.player_name}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 pr-4 text-[#FAFAFA]">
                          {p.role}{" "}
                          <span className="tabular-nums text-[12px] text-[#8E8E93]">
                            {p.is_fixed_pay
                              ? "(FIXED)"
                              : `(${(p.weight_bps / 10_000).toFixed(2)}x · ${p.minutes_played}m)`}
                          </span>
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 text-right text-[#FAFAFA]">
                          {formatSilver(p.base_payout_silver, language)}
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 text-right text-[#34D399]">
                          {p.fine_bonus_silver > 0
                            ? `+${formatSilver(p.fine_bonus_silver, language)}`
                            : "—"}
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 text-right text-[#F87171]">
                          {p.fines_applied_silver > 0
                            ? `-${formatSilver(p.fines_applied_silver, language)}`
                            : "—"}
                        </td>
                        <td className="tabular-nums py-2.5 text-right font-semibold text-[#E2B866]">
                          {formatSilver(p.net_payout_silver, language)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {showMarkdown && (
                <pre className="code-mono mt-4 overflow-x-auto rounded-lg border border-white/[0.07] bg-[#08080A] p-4 text-[12px] leading-relaxed text-[#FAFAFA]">
                  {splitResponse.discord_markdown}
                </pre>
              )}
            </Panel>

            {splitHistory.length > 0 && (
              <Panel className="p-5">
                <h4 className="mb-3 text-[14.5px] font-semibold text-[#FAFAFA]">
                  {t.recentSplits}
                </h4>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {splitHistory.map((rec) => (
                    <div
                      key={rec.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-[#08080A] px-3.5 py-2.5 text-[13px] transition-colors hover:bg-[#17171A]"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#FAFAFA]">
                          {rec.title}
                        </div>
                        <div className="tabular-nums mt-0.5 text-[12px] text-[#8E8E93]">
                          {rec.created_at.slice(0, 16).replace("T", " ")} UTC ·{" "}
                          <span className="font-semibold text-[#E2B866]">
                            {formatSilver(
                              rec.net_distributable_silver,
                              language,
                            )}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await copyToClipboard(rec.discord_markdown);
                          onNotify(t.copied);
                        }}
                        className="wl-btn-secondary shrink-0 rounded-md px-2.5 py-1 text-[12px]"
                      >
                        Discord
                      </button>
                    </div>
                  ))}
                </div>
              </Panel>
            )}
          </div>
        ))}
    </div>
  );
}
