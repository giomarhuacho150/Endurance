import { useEffect, useMemo, useRef, useState } from "react";
import {
  Coins,
  LockKeyhole,
  Plus,
  ReceiptText,
  Save,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { SplitChest, type SplitChestSnapshot } from "./SplitChest";
import { SilverInput } from "./SilverInput";
import { ReceiptExportActions, SplitSummaryCard } from "./SplitReceiptPreview";
import { ACTIVITY_PARTY_CAP, formatSilver } from "../lib/i18n";
import {
  buildSavePayload,
  formatReceiptDiscordText,
  generateFolioId,
  participantRoleLabel,
  type FineDestinationMode,
  type ReceiptMissingPlayer,
  type SplitParticipantInputRow,
  type SplitReceiptData,
} from "../lib/splitReceipt";
import { api } from "../lib/tauri";
import type {
  ActivityProfile,
  AlbionServer,
  Language,
  PingSplitRecord,
  RepairsOrder,
  RoleBonus,
  SplitInput,
  SplitParticipantRole,
  SplitResult,
} from "../types/pandora";

interface LootSplitStudioProps {
  locked: boolean;
  chest: SplitChestSnapshot;
  guildName?: string;
  language: Language;
  server?: AlbionServer;
  contentTitle: string;
  activity: ActivityProfile;
  initialChestSilver: number;
  initialParticipantNames?: string[];
  missingPlayers: ReceiptMissingPlayer[];
  onClose: () => void;
  onSplitSaved?: (record: PingSplitRecord) => void;
}

function formatUtcStamp(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} · ${hh}:${min} UTC`;
}

function createSplitId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `ping-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildInitialRoster(
  names: string[] | undefined,
): SplitParticipantInputRow[] {
  if (!names || names.length === 0) return [];
  const seen = new Set<string>();
  const out: SplitParticipantInputRow[] = [];
  for (const raw of names) {
    const clean = raw.trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: key,
      name: clean,
      role: "member",
      penaltyKind: "none",
      penaltyValue: 0,
      penaltyReason: "",
    });
  }
  return out;
}

const field =
  "flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-zinc-400";
const control =
  "wl-input h-9 w-full min-w-0 rounded-lg px-2.5 font-semibold 2xl:h-10";
const roles: SplitParticipantRole[] = ["member", "caller", "scout", "excluded"];

function Percentage({
  value,
  label,
  onChange,
}: {
  value: number;
  label: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      className={control}
      value={draft ?? (value || "")}
      placeholder="0"
      onBlur={() => setDraft(null)}
      onChange={(event) => {
        const raw = event.target.value;
        if (!/^\d{0,3}([.,]\d{0,2})?$/.test(raw)) return;
        const next = Number(raw.replace(",", ".")) || 0;
        if (next > 100) return;
        setDraft(raw);
        onChange(next);
      }}
    />
  );
}

function Amount({
  language,
  label,
  value,
  onChange,
}: {
  language: Language;
  label: string;
  value: RoleBonus;
  onChange: (value: RoleBonus) => void;
}) {
  const es = language === "es";
  return (
    <div className="flex min-w-0 items-center gap-1">
      {value.kind === "percent" ? (
        <Percentage
          label={label}
          value={value.bps / 100}
          onChange={(n) =>
            onChange({ kind: "percent", bps: Math.round(n * 100) })
          }
        />
      ) : (
        <SilverInput
          language={language}
          ariaLabel={label}
          value={value.amount_silver}
          onChange={(n) => onChange({ kind: "fixed", amount_silver: n })}
          className={control}
        />
      )}
      <select
        aria-label={(es ? "Unidad · " : "Unit · ") + label}
        className="h-9 shrink-0 rounded-md bg-white/[0.06] px-1 text-[11px] text-zinc-200 2xl:h-10"
        value={value.kind}
        onChange={(e) =>
          onChange(
            e.target.value === "fixed"
              ? { kind: "fixed", amount_silver: 0 }
              : { kind: "percent", bps: 0 },
          )
        }
      >
        <option value="percent">%</option>
        <option value="fixed">{es ? "Fijo" : "Fixed"}</option>
      </select>
    </div>
  );
}

export function LootSplitStudio({
  language,
  server,
  guildName,
  contentTitle,
  activity,
  initialChestSilver,
  initialParticipantNames,
  missingPlayers: initialMissing,
  chest,
  locked,
  onClose,
  onSplitSaved,
}: LootSplitStudioProps) {
  const es = language === "es";
  const [review, setReview] = useState(false);
  const [missingPlayers, setMissingPlayers] = useState(initialMissing);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  const [recordId] = useState(createSplitId);
  const [utcStamp] = useState(() => formatUtcStamp(new Date()));
  const [chestSilver, setChestSilver] = useState(initialChestSilver);
  const [fromSession, setFromSession] = useState(
    initialChestSilver > 0 && chest.members.length > 0,
  );
  const [bankRepair, setBankRepair] = useState(0);
  const [guildTaxPct, setGuildTaxPct] = useState(0);
  const [repairsOrder, setRepairsOrder] = useState<RepairsOrder>("before_tax");
  const [callerBonus, setCallerBonus] = useState<RoleBonus>({
    kind: "percent",
    bps: 0,
  });
  const [scoutBonus, setScoutBonus] = useState<RoleBonus>({
    kind: "percent",
    bps: 0,
  });
  const [fineDestination, setFineDestination] =
    useState<FineDestinationMode>("redistribute");
  const [roster, setRoster] = useState(() =>
    buildInitialRoster(initialParticipantNames),
  );
  const [draft, setDraft] = useState("");
  const [slots, setSlots] = useState(
    String(ACTIVITY_PARTY_CAP[activity] ?? 20),
  );
  const [exporting, setExporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const saved = useRef("");
  const included = roster.filter((p) => p.role !== "excluded").length;
  const [response, setResponse] = useState<{
    input: SplitInput;
    missingPlayers: ReceiptMissingPlayer[];
    receipt?: SplitReceiptData;
    error?: string;
  }>();

  const input = useMemo<SplitInput>(
    () => ({
      session_title: contentTitle,
      activity,
      valuation: {
        mode: "manual_closed_price",
        closed_silver: chestSilver,
      },
      expenses: [
        { label: "Repairs", amount_silver: bankRepair, reimburse_to: null },
      ],
      repairs_order: repairsOrder,
      guild_tax_bps: Math.round(guildTaxPct * 100),
      caller_bonus: callerBonus,
      scout_bonus: scoutBonus,
      fine_destination:
        fineDestination === "guild_bank"
          ? "guild_fund"
          : "redistribute_to_party",
      participants: roster.map((row) => ({
        player_name: row.name,
        role: row.role,
        pay_mode: {
          kind: "weighted_share",
          weight_bps: 10_000,
          minutes_played: 1,
        },
        fines:
          row.role === "excluded" || !row.penaltyValue
            ? []
            : [
                {
                  reason: row.penaltyReason,
                  amount_silver:
                    row.penaltyKind === "fixed" ? row.penaltyValue : 0,
                  percent_bps:
                    row.penaltyKind === "percent"
                      ? Math.round(row.penaltyValue * 100)
                      : 0,
                },
              ],
      })),
    }),
    [
      contentTitle,
      activity,
      chestSilver,
      bankRepair,
      repairsOrder,
      guildTaxPct,
      callerBonus,
      scoutBonus,
      fineDestination,
      roster,
    ],
  );

  useEffect(() => {
    if (!included) return;
    let active = true;
    function toReceipt(result: SplitResult): SplitReceiptData {
      return {
        folioId: generateFolioId(recordId),
        guildName,
        remainder: result.rounding_remainder_silver,
        server,
        title: contentTitle,
        activity,
        utcStamp,
        partyCap: ACTIVITY_PARTY_CAP[activity],
        missingPlayers,
        repairsOrder,
        gross: result.effective_gross_silver,
        repair: result.expenses_total_silver,
        guildTax: result.guild_tax_silver,
        uncoveredExpenses: result.uncovered_expenses_silver,
        totalDeductions: result.total_deductions_silver,
        netAfterRepair: result.net_after_expenses_silver,
        players: included,
        callerPct: callerBonus.kind === "percent" ? callerBonus.bps / 100 : 0,
        callerSilver: result.caller_bonus_silver,
        scoutPct: scoutBonus.kind === "percent" ? scoutBonus.bps / 100 : 0,
        activeScouts: result.scout_count,
        scoutsTotalSilver: result.scout_bonus_silver,
        perScoutSilver: result.per_scout_bonus_silver,
        distributable: result.total_players_payout_silver,
        perPerson: result.base_per_person_silver,
        fineDestination:
          result.fine_destination === "guild_fund"
            ? "guild_bank"
            : "redistribute",
        totalPenaltiesSilver: result.fines_collected_silver,
        penaltiesToGuildBank: result.fines_to_guild_silver,
        penaltiesRedistributed: result.fines_redistributed_silver,
        participants: result.payouts.map((p, i) => ({
          name: p.player_name,
          role: p.role,
          basePayout: p.base_payout_silver,
          roleBonusSilver: p.role_bonus_silver,
          penaltySilver: p.fines_applied_silver,
          unpaidDebt: p.unpaid_fine_debt_silver,
          penaltyKind: roster[i].penaltyKind,
          penaltyValue: roster[i].penaltyValue,
          penaltyReason: roster[i].penaltyReason,
          bonusSilver: p.fine_bonus_silver,
          finalPayout: p.net_payout_silver,
        })),
      };
    }
    api.calculateSplit(input, language, false).then(
      ({ result }) => {
        if (active)
          setResponse({ input, missingPlayers, receipt: toReceipt(result) });
      },
      (error) => {
        if (active)
          setResponse({
            input,
            missingPlayers,
            error: es
              ? String(error)
              : "Check the available silver and role bonuses.",
          });
      },
    );
    return () => {
      active = false;
    };
  }, [
    input,
    language,
    es,
    recordId,
    guildName,
    server,
    contentTitle,
    activity,
    utcStamp,
    missingPlayers,
    repairsOrder,
    included,
    callerBonus,
    scoutBonus,
    roster,
  ]);

  // Keep the preview stable while IPC is pending. Only the exact request
  // currently on screen can be saved or exported.
  const current =
    response?.input === input && response.missingPlayers === missingPlayers;
  const preview = included ? response?.receipt : null;
  const data = current && preview ? preview : null;
  const valid = !!data && data.gross > 0;
  async function save(receipt: SplitReceiptData) {
    const payload = buildSavePayload(
      recordId,
      receipt,
      formatReceiptDiscordText(receipt, language),
    );
    const key = JSON.stringify(payload);
    if (saved.current === key) return true;
    setSaving(true);
    setNotice("");
    try {
      const record = await api.savePingSplit(payload);
      saved.current = key;
      onSplitSaved?.(record);
      return true;
    } catch {
      setNotice(
        es ? "No se pudo guardar el reparto." : "Could not save split.",
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  function addPlayers(text: string) {
    const candidates = buildInitialRoster(text.split(/[\r\n,;\t]+/));
    const added = candidates.filter((p) => !roster.some((r) => r.id === p.id));
    if (roster.length + added.length > 200) {
      setNotice(
        es ? "El máximo es de 200 jugadores." : "Maximum of 200 players.",
      );
      return;
    }
    setNotice(
      added.length
        ? ""
        : es
          ? "Revisa los nombres repetidos."
          : "Check for duplicate names.",
    );
    setRoster([...roster, ...added]);
    setDraft("");
  }

  function update(id: string, patch: Partial<SplitParticipantInputRow>) {
    setRoster(
      roster.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }
  const grossLabel = es ? "Total del cofre" : "Gross chest silver";
  const repairLabel = es ? "Reparaciones" : "Repairs";
  const taxLabel = es ? "Impuesto del gremio (%)" : "Guild tax (%)";
  const addLabel = es ? "Añadir" : "Add";
  const busy = saving || exporting;
  const hasFines = roster.some(
    (p) => p.penaltyValue > 0 && p.role !== "excluded",
  );
  const grid =
    "grid grid-cols-[minmax(0,1fr)_auto_minmax(115px,0.8fr)_26px] items-center gap-2 2xl:gap-4";
  return (
    <dialog
      ref={dialog}
      aria-labelledby="split-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="wl-animate-card m-auto h-[calc(100vh-40px)] max-h-none w-[calc(100vw-48px)] max-w-none overflow-hidden rounded-xl border border-white/[0.08] bg-[#09090B] text-zinc-100 backdrop:bg-black/80"
    >
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center gap-4 border-b border-white/[0.08] px-5 py-3 2xl:px-7 2xl:py-4">
          <h1
            id="split-title"
            className="flex shrink-0 items-center gap-2 text-[21px] font-semibold"
          >
            <Coins size={20} className="text-zinc-400" />
            {es ? "Repartir Loot" : "Split Loot"}
          </h1>
          <div
            className="flex shrink-0 rounded-lg border border-white/[0.08] bg-[#111114] p-0.5"
            role="tablist"
            aria-labelledby="split-title"
          >
            {[
              es ? "Reparto" : "Split",
              es ? "Ítems y cofre" : "Items and chest",
            ].map((label, index) => (
              <button
                type="button"
                key={label}
                role="tab"
                id={"studio-tab-" + index}
                tabIndex={review === !!index ? 0 : -1}
                aria-selected={review === !!index}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    const next =
                      dialog.current?.querySelector<HTMLButtonElement>(
                        "#studio-tab-" + (1 - index),
                      );
                    next?.focus();
                    next?.click();
                  }
                }}
                aria-controls={"studio-panel-" + index}
                disabled={busy}
                onClick={() => setReview(!!index)}
                className="rounded-md px-4 py-1.5 text-[12px] font-semibold text-zinc-400 hover:text-white aria-selected:bg-white/10 aria-selected:text-white"
              >
                {label}
              </button>
            ))}
          </div>
          <span className="min-w-0 truncate text-[13px] text-zinc-400">
            {contentTitle}
          </span>
          <span className="ml-auto text-xs text-[#D9535F]" role="status">
            {notice}
          </span>
          {!review && (
            <button
              type="button"
              className="wl-btn-secondary flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs"
              disabled={!valid || busy}
              onClick={async () => {
                if (data && (await save(data))) onClose();
              }}
            >
              <Save size={14} />
              {es ? "Guardar y cerrar" : "Save and close"}
            </button>
          )}
          <button
            type="button"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
            aria-label={es ? "Cerrar" : "Close"}
            disabled={busy}
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </header>
        <SplitChest
          language={language}
          active={review}
          chest={chest}
          onReturn={(pending) => {
            if (pending) setMissingPlayers(pending);
            setReview(false);
            dialog.current
              ?.querySelector<HTMLButtonElement>("#studio-tab-0")
              ?.focus();
          }}
        />
        <div
          id="studio-panel-0"
          role="tabpanel"
          aria-labelledby="studio-tab-0"
          hidden={review}
          className="grid min-h-0 flex-1 grid-cols-[minmax(0,58fr)_minmax(0,42fr)]"
        >
          <fieldset
            disabled={busy}
            className="flex min-h-0 min-w-0 flex-col px-5 py-4 2xl:px-7 2xl:py-6"
          >
            <div className="grid shrink-0 grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-3 border-b border-white/[0.08] pb-5 2xl:gap-5 2xl:pb-6">
              <div className={field}>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  {grossLabel}
                  <span className="rounded-full bg-white/[0.06] px-2 text-[10px] leading-[18px] font-medium text-zinc-400">
                    {fromSession
                      ? es
                        ? "Desde sesión en vivo"
                        : "From live session"
                      : es
                        ? "Monto manual"
                        : "Manual amount"}
                  </span>
                </div>
                {locked ? (
                  <output
                    aria-label={grossLabel}
                    className="font-display flex h-9 items-center justify-between gap-1 rounded-lg border border-white/[0.08] bg-[#16161A] px-3 text-[16px] font-bold text-[#D4B475] 2xl:h-10"
                  >
                    {formatSilver(chestSilver, language)}
                    <LockKeyhole
                      size={14}
                      aria-label={es ? "De la sesión" : "From session"}
                      className="text-zinc-400"
                    />
                  </output>
                ) : (
                  <SilverInput
                    language={language}
                    value={chestSilver}
                    onChange={(value) => {
                      setChestSilver(value);
                      setFromSession(false);
                    }}
                    className={control}
                    ariaLabel={grossLabel}
                    autoFocus
                  />
                )}
              </div>
              <label className={field}>
                {repairLabel}
                <SilverInput
                  language={language}
                  value={bankRepair}
                  onChange={setBankRepair}
                  className={control}
                  ariaLabel={repairLabel}
                />
              </label>
              <label className={field}>
                {taxLabel}
                <Percentage
                  label={taxLabel}
                  value={guildTaxPct}
                  onChange={setGuildTaxPct}
                />
              </label>
              <div className={field}>
                {es ? "Aplicar reparaciones" : "Apply repairs"}
                <div className="relative grid h-9 grid-cols-2 rounded-lg border border-white/[0.08] bg-[#111114] p-0.5 2xl:h-10">
                  <span
                    aria-hidden
                    className="wl-slide absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-white/10"
                    style={{
                      transform:
                        repairsOrder === "before_tax" ? "" : "translateX(100%)",
                    }}
                  />
                  {(["before_tax", "after_tax"] as const).map((order) => (
                    <button
                      key={order}
                      type="button"
                      aria-pressed={repairsOrder === order}
                      onClick={() => setRepairsOrder(order)}
                      className="relative px-0.5 text-[11px] leading-tight hover:text-white aria-pressed:text-white 2xl:text-[12px]"
                    >
                      {order === "before_tax"
                        ? es
                          ? "Antes del impuesto"
                          : "Before tax"
                        : es
                          ? "Después del impuesto"
                          : "After tax"}
                    </button>
                  ))}
                </div>
              </div>
              {(["Caller", "Scout"] as const).map((role) => {
                const label = es
                  ? role === "Caller"
                    ? "Para Caller"
                    : "Para Scouts"
                  : role + " bonus";
                const bonus = role === "Caller" ? callerBonus : scoutBonus;
                const unassigned =
                  (bonus.kind === "percent" ? bonus.bps : bonus.amount_silver) >
                    0 && !roster.some((p) => p.role === role.toLowerCase());
                return (
                  <div key={role} className={field}>
                    {label}
                    <Amount
                      language={language}
                      label={label}
                      value={bonus}
                      onChange={
                        role === "Caller" ? setCallerBonus : setScoutBonus
                      }
                    />
                    {unassigned && (
                      <p
                        role="status"
                        className="wl-animate-fade text-[11px] leading-snug text-zinc-400"
                      >
                        {es
                          ? `Marca un ${role} abajo para aplicarlo`
                          : `Mark a ${role} below to apply it`}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex shrink-0 items-center gap-2 py-4 2xl:py-5">
              <h2 className="mr-auto flex items-center gap-2 text-[17px] font-semibold 2xl:text-[19px]">
                {es ? "Participantes" : "Participants"}
                <span className="text-sm text-zinc-400">{included}</span>
              </h2>
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && draft.trim()) addPlayers(draft);
                }}
                onPaste={(e) => {
                  const names = e.clipboardData.getData("text");
                  if (names.trim()) {
                    e.preventDefault();
                    addPlayers(names);
                  }
                }}
                className="wl-input h-9 w-[45%] rounded-lg px-3"
                aria-label={es ? "Añadir jugadores" : "Add players"}
                placeholder={
                  es ? "Nombre o pega una lista" : "Name or paste a list"
                }
              />
              <button
                type="button"
                className="wl-btn-secondary flex h-9 items-center gap-1 rounded-lg px-3 text-[12px]"
                disabled={!draft.trim()}
                onClick={() => addPlayers(draft)}
              >
                <Plus size={14} />
                {addLabel}
              </button>
            </div>
            {hasFines && (
              <label className="mb-3 flex items-center gap-2 text-xs text-zinc-400">
                {es ? "Destino de las multas" : "Fine destination"}
                <select
                  className="rounded bg-[#16161A] px-2 py-1 text-zinc-100"
                  value={fineDestination}
                  onChange={(event) =>
                    setFineDestination(
                      event.target.value as FineDestinationMode,
                    )
                  }
                >
                  <option value="redistribute">
                    {es
                      ? "Redistribuir entre jugadores"
                      : "Redistribute to players"}
                  </option>
                  <option value="guild_bank">
                    {es ? "Banco del gremio" : "Guild bank"}
                  </option>
                </select>
              </label>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div
                className={
                  grid +
                  " sticky top-0 z-10 rounded-md bg-[#16161A] py-2 text-[11px] font-medium text-zinc-400"
                }
              >
                <span className="pl-2">{es ? "Jugador" : "Player"}</span>
                <span className="w-[239px] pl-2 2xl:w-[276px]">
                  {es ? "Rol" : "Role"}
                </span>
                <span>{es ? "Multa" : "Fine"}</span>
              </div>
              {roster.length === 0 && (
                <div className="flex h-[80%] flex-col items-center justify-center gap-3 text-[13px] text-zinc-400">
                  <Users size={30} strokeWidth={1.5} />
                  {es
                    ? "Pega nombres separados por comas o saltos de línea."
                    : "Paste names separated by commas or line breaks."}
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={200}
                      aria-label={es ? "Plazas sin nombre" : "Unnamed slots"}
                      className="wl-input h-9 w-20 rounded-lg px-2"
                      value={slots}
                      onChange={(event) => setSlots(event.target.value)}
                    />
                    <button
                      type="button"
                      className="wl-btn-secondary h-9 rounded-lg px-3 text-xs"
                      disabled={
                        !Number.isInteger(+slots) || +slots < 1 || +slots > 200
                      }
                      onClick={() =>
                        setRoster(
                          buildInitialRoster(
                            Array.from(
                              { length: +slots },
                              (_, i) => (es ? "Miembro " : "Member ") + (i + 1),
                            ),
                          ),
                        )
                      }
                    >
                      {es ? "Crear plazas sin nombre" : "Add unnamed players"}
                    </button>
                  </div>
                </div>
              )}
              <ul className="divide-y divide-white/[0.08]">
                {roster.map((p) => (
                  <li key={p.id} className="py-1.5 2xl:py-2">
                    <div className={grid}>
                      <span
                        className="truncate pl-2 text-[13px] font-semibold 2xl:text-sm"
                        title={p.name}
                      >
                        {p.name}
                      </span>
                      <div
                        role="group"
                        aria-label={p.name}
                        className="flex w-[239px] justify-between gap-0.5 2xl:w-[276px]"
                      >
                        {roles.map((role) => (
                          <button
                            key={role}
                            type="button"
                            aria-pressed={p.role === role}
                            onClick={() => update(p.id, { role })}
                            className="flex-1 rounded-md border border-transparent px-1 py-1.5 text-[11.5px] font-medium text-zinc-400 hover:bg-white/[0.06] hover:text-white aria-pressed:border-white/[0.08] aria-pressed:bg-white/10 aria-pressed:text-white 2xl:px-2 2xl:text-[12px]"
                          >
                            {participantRoleLabel(role, language)}
                          </button>
                        ))}
                      </div>
                      {p.role === "excluded" ? (
                        <span className="pl-2 text-zinc-500">—</span>
                      ) : (
                        <Amount
                          language={language}
                          label={(es ? "Multa · " : "Fine · ") + p.name}
                          value={
                            p.penaltyKind === "percent"
                              ? {
                                  kind: "percent",
                                  bps: Math.round(p.penaltyValue * 100),
                                }
                              : { kind: "fixed", amount_silver: p.penaltyValue }
                          }
                          onChange={(next) =>
                            update(p.id, {
                              penaltyKind: next.kind,
                              penaltyValue:
                                next.kind === "percent"
                                  ? next.bps / 100
                                  : next.amount_silver,
                            })
                          }
                        />
                      )}
                      <button
                        type="button"
                        aria-label={(es ? "Quitar " : "Remove ") + p.name}
                        className="rounded-md p-1 text-zinc-500 hover:text-zinc-100"
                        onClick={() =>
                          setRoster(roster.filter((row) => row.id !== p.id))
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {p.role !== "excluded" && p.penaltyValue > 0 && (
                      <input
                        className="wl-input mt-2 w-full rounded-md px-2 py-1"
                        aria-label={(es ? "Motivo · " : "Reason · ") + p.name}
                        placeholder={es ? "Motivo opcional" : "Optional reason"}
                        value={p.penaltyReason}
                        onChange={(e) =>
                          update(p.id, { penaltyReason: e.target.value })
                        }
                      />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </fieldset>
          <aside className="flex min-h-0 min-w-0 flex-col border-l border-white/[0.08] bg-[#111114]">
            <div
              className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pt-4 2xl:px-7 2xl:pt-7"
              aria-busy={!current && !!included}
            >
              {preview ? (
                <SplitSummaryCard data={preview} language={language} />
              ) : (
                <div
                  role="status"
                  className="flex h-full flex-col items-center justify-center gap-3 px-5 text-center text-[13px] text-zinc-400"
                >
                  <ReceiptText size={32} strokeWidth={1.5} />
                  <h2 className="text-[20px] font-semibold text-zinc-100">
                    {es ? "Comprobante de reparto" : "Loot split receipt"}
                  </h2>
                  {!included
                    ? es
                      ? "Añade al menos un jugador con derecho a pago."
                      : "Include at least one player."
                    : (current && response?.error) ||
                      (es ? "Calculando…" : "Calculating…")}
                </div>
              )}
            </div>
            <div className="shrink-0 border-t border-white/[0.08] p-4 2xl:p-6">
              <ReceiptExportActions
                data={data}
                language={language}
                disabled={!valid || busy}
                onNotify={setNotice}
                onExport={save}
                onBusy={setExporting}
              />
            </div>
          </aside>
        </div>
      </div>
    </dialog>
  );
}
