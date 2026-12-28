import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Coins,
  Crown,
  Eye,
  User,
  UserMinus,
  LockKeyhole,
  Plus,
  ReceiptText,
  Save,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { SplitChest, type SplitChestSnapshot } from "./SplitChest";
import { SilverIcon } from "./icons/SilverIcon";
import { SilverInput } from "./SilverInput";
import { ActivityBackdrop, ReceiptExportActions, SplitSummaryCard } from "./SplitReceiptPreview";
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
  "font-display h-full w-full min-w-0 flex-1 bg-transparent px-2.5 text-[16px] font-semibold text-zinc-100 outline-none placeholder:text-zinc-400";
const roleIcons = { member: User, caller: Crown, scout: Eye, excluded: UserMinus };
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
    <div className="flex h-11 min-w-0 items-center rounded-lg border border-white/[0.1] bg-elevated pr-1 focus-within:border-zinc-400 focus-within:ring-1 focus-within:ring-zinc-400/30">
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
      <div
        role="group"
        aria-label={(es ? "Unidad · " : "Unit · ") + label}
        className="flex shrink-0 rounded-md bg-canvas p-0.5"
      >
        {(["percent", "fixed"] as const).map((kind) => (
          <button
            type="button"
            key={kind}
            aria-pressed={kind === value.kind}
            onClick={() => {
              if (value.kind !== kind)
                onChange(
                  kind === "fixed"
                    ? { kind, amount_silver: 0 }
                    : { kind, bps: 0 },
                );
            }}
            className="h-7 min-w-7 rounded px-1.5 text-[11px] font-semibold text-zinc-400 hover:text-white aria-pressed:bg-white/[0.14] aria-pressed:text-white"
          >
            {kind === "percent" ? "%" : es ? "Fijo" : "Fixed"}
          </button>
        ))}
      </div>
    </div>
  );
}

function Money({
  label,
  language,
  value,
  onChange,
  locked,
  hero,
}: {
  label: string;
  language: Language;
  value: number;
  onChange: (amount: number) => void;
  locked?: boolean;
  hero?: boolean;
}) {
  return (
    <div
      className={`flex min-w-0 items-center gap-1 rounded-lg border bg-inset px-3 focus-within:border-white focus-within:ring-2 focus-within:ring-white/20 ${hero ? "h-11 border-white/35" : "h-11 border-white/[0.1]"}`}
    >
      <SilverIcon className="shrink-0" />
      {locked ? (
        <>
          <output
            aria-label={label}
            className="font-display flex-1 truncate px-2 text-[22px] font-semibold text-white"
          >
            {formatSilver(value, language)}
          </output>
          <LockKeyhole
            size={14}
            aria-label={language === "es" ? "De la sesión" : "From session"}
          />
        </>
      ) : (
        <SilverInput
          language={language}
          value={value}
          onChange={onChange}
          autoFocus={hero}
          ariaLabel={label}
          className={control + (hero ? " !text-[22px] !text-white" : "")}
        />
      )}
      <span className="rounded-full bg-white/[0.07] px-2 py-1 text-[11px] text-zinc-300">
        {language === "es" ? "plata" : "silver"}
      </span>
    </div>
  );
}

function Fine({
  player,
  language,
  onChange,
}: {
  player: SplitParticipantInputRow;
  language: Language;
  onChange: (patch: Partial<SplitParticipantInputRow>) => void;
}) {
  const es = language === "es";
  const [expanded, setExpanded] = useState(false);
  if (!expanded && !player.penaltyValue)
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="inline-flex items-center gap-1 justify-self-start rounded-full border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white"
      >
        <Plus size={13} />
        {es ? "Multa" : "Fine"}
      </button>
    );
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Amount
        language={language}
        label={(es ? "Multa · " : "Fine · ") + player.name}
        value={
          player.penaltyKind === "percent"
            ? { kind: "percent", bps: Math.round(player.penaltyValue * 100) }
            : { kind: "fixed", amount_silver: player.penaltyValue }
        }
        onChange={(v) =>
          onChange({
            penaltyKind: v.kind,
            penaltyValue: v.kind === "percent" ? v.bps / 100 : v.amount_silver,
          })
        }
      />
      <button
        className="shrink-0 text-zinc-400 hover:text-white"
        type="button"
        aria-label={
          (es ? "Quitar multa de " : "Remove fine for ") + player.name
        }
        onClick={() => {
          onChange({ penaltyKind: "none", penaltyValue: 0, penaltyReason: "" });
          setExpanded(false);
        }}
      >
        <X size={15} />
      </button>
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
  const returnToSplit = useCallback((pending?: ReceiptMissingPlayer[]) => {
    if (pending) setMissingPlayers(pending);
    setReview(false);
    dialog.current?.querySelector<HTMLButtonElement>("#studio-tab-0")?.focus();
  }, []);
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
  const [showTax, setShowTax] = useState(false);
  const [tax, setTax] = useState<RoleBonus>({ kind: "percent", bps: 0 });
  const fixedTax = tax.kind === "fixed" ? tax.amount_silver : 0;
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
        // The engine accepts basis points for variable tax and explicit costs for flat reserves.
        ...(fixedTax
          ? [
              {
                label: "Guild tax",
                amount_silver: fixedTax,
                reimburse_to: null,
              },
            ]
          : []),
      ],
      repairs_order: repairsOrder,
      guild_tax_bps: tax.kind === "percent" ? tax.bps : 0,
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
      tax,
      fixedTax,
      callerBonus,
      scoutBonus,
      fineDestination,
      roster,
    ],
  );

  useEffect(() => {
    if (!included) return;
    if (
      fixedTax &&
      fixedTax > chestSilver - (repairsOrder === "before_tax" ? bankRepair : 0)
    ) {
      setResponse({
        input,
        missingPlayers,
        error: es
          ? "No queda suficiente plata para el impuesto fijo."
          : "Insufficient silver for the fixed tax.",
      });
      return;
    }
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
        partyCap:
          (ACTIVITY_PARTY_CAP[activity] ?? 0) >= roster.length
            ? ACTIVITY_PARTY_CAP[activity]
            : null,
        missingPlayers,
        repairsOrder,
        gross: result.effective_gross_silver,
        repair: result.expenses_total_silver - fixedTax,
        guildTax: result.guild_tax_silver + fixedTax,
        uncoveredExpenses: result.uncovered_expenses_silver,
        totalDeductions: result.total_deductions_silver,
        netAfterRepair: result.net_after_expenses_silver + fixedTax,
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
    fixedTax,
    bankRepair,
    chestSilver,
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
  const taxSummary = tax.kind === "percent"
    ? tax.bps ? `${tax.bps / 100}%` : ""
    : fixedTax ? `${formatSilver(fixedTax, language)} ${es ? "plata" : "silver"}` : "";
  const taxLabel = es ? "Impuesto del gremio" : "Guild tax";
  const addLabel = es ? "Añadir" : "Add";
  const busy = saving || exporting;
  const hasFines = roster.some(
    (p) => p.penaltyValue > 0 && p.role !== "excluded",
  );
  const grid =
    "grid grid-cols-[minmax(124px,1fr)_116px_minmax(174px,0.8fr)_28px] @[650px]:grid-cols-[minmax(150px,1fr)_266px_minmax(174px,0.8fr)_28px] items-center gap-3";
  return (
    <dialog
      ref={dialog}
      aria-labelledby="split-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="wl-animate-card tabular-nums m-auto h-[calc(100vh-40px)] max-h-none w-[calc(100vw-48px)] max-w-none overflow-hidden rounded-xl border border-white/[0.08] bg-canvas text-zinc-100 backdrop:bg-black/80"
    >
      <div className="flex h-full flex-col [&_#studio-panel-1_span.font-display]:text-white">
        <style>{`
          #studio-panel-1 > section:last-child > p.flex-1:not([role]) {
            background: radial-gradient(ellipse at center, #1e2534, #161b26 72%);
            color: #d4d4d8;
            font-size: 15px;
            line-height: 1.65;
            padding-inline: 15%;
            text-wrap: balance;
          }
        `}</style>
        <header className="relative isolate flex shrink-0 items-center gap-4 border-b border-white/[0.08] px-5 py-3 2xl:px-7 2xl:py-4">
          {!review && <ActivityBackdrop activity={activity} />}
          <h1
            id="split-title"
            className="flex shrink-0 items-center gap-2 text-[21px] font-semibold"
          >
            <Coins size={20} className="text-zinc-400" />
            {es ? "Repartir Loot" : "Split Loot"}
          </h1>
          <div
            className="flex shrink-0 rounded-lg border border-white/[0.08] bg-surface p-0.5"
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
          <span className="min-w-0 truncate text-[13px] text-zinc-200">
            {contentTitle}
          </span>
          <span className="ml-auto text-xs text-zinc-300" role="status">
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
          onReturn={returnToSplit}
        />
        <div
          id="studio-panel-0"
          role="tabpanel"
          aria-labelledby="studio-tab-0"
          hidden={review}
          className="grid min-h-0 flex-1 grid-cols-[minmax(0,60fr)_minmax(0,40fr)]"
        >
          <fieldset
            disabled={busy}
            className="flex min-h-0 min-w-0 flex-col gap-5 overflow-y-auto p-4 2xl:p-6"
          >
            <section className="shrink-0 rounded-xl border border-white/[0.08] bg-surface px-5 py-4 2xl:p-6">
              <div className="mb-3 flex items-center justify-between gap-3 2xl:mb-5">
                <h2 className="text-[17px] font-semibold 2xl:text-[19px]">
                  {es ? "Caja y reglas" : "Chest and rules"}
                </h2>
                <button
                  type="button"
                  aria-expanded={showTax}
                  aria-controls="guild-tax-options"
                  onClick={() => setShowTax((open) => !open)}
                  className="flex items-center gap-1.5 py-1 text-xs font-medium text-zinc-400 hover:text-white aria-expanded:text-white"
                >
                  {showTax ? <X size={14} /> : <Plus size={14} />}
                  {taxLabel}
                  {taxSummary && <strong className="text-zinc-100">{taxSummary}</strong>}
                </button>
              </div>
              <div className="grid grid-cols-2 items-start gap-x-5 gap-y-4">
                <div className={field}>
                  <div className="flex items-center justify-between gap-1">
                    {grossLabel}
                    <span className="text-[11px] font-normal text-zinc-400">
                      {fromSession
                        ? es
                          ? "En vivo"
                          : "Live"
                        : es
                          ? "Manual"
                          : "Manual"}
                    </span>
                  </div>
                  <Money
                    language={language}
                    value={chestSilver}
                    label={grossLabel}
                    locked={locked}
                    hero
                    onChange={(value) => {
                      setChestSilver(value);
                      setFromSession(false);
                    }}
                  />
                </div>
                <label className={field}>
                  {repairLabel}
                  <Money
                    language={language}
                    label={repairLabel}
                    value={bankRepair}
                    onChange={setBankRepair}
                  />
                </label>
                {(["Caller", "Scout"] as const).map((role) => {
                  const bonus = role === "Caller" ? callerBonus : scoutBonus;
                  const unit = bonus.kind === "percent" ? "%" : es ? "Plata" : "Silver";
                  const label = `${unit} ${role === "Caller" ? "Caller" : "Scouts"}`;
                  const unassigned =
                    (bonus.kind === "percent"
                      ? bonus.bps
                      : bonus.amount_silver) > 0 &&
                    !roster.some((p) => p.role === role.toLowerCase());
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
              <div
                id="guild-tax-options"
                hidden={!showTax}
                className="mt-4 grid grid-cols-2 items-start gap-5 [&[hidden]]:hidden"
              >
                <div className={field}>
                  {taxLabel}
                  <Amount
                    language={language}
                    label={taxLabel}
                    value={tax}
                    onChange={setTax}
                  />
                </div>
                <div className={field}>
                  {es ? "Aplicar reparaciones" : "Apply repairs"}
                  <div className="relative grid h-11 grid-cols-2 rounded-lg border border-white/[0.08] bg-inset p-0.5">
                    <span
                      aria-hidden
                      className="wl-slide absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-white/10"
                      style={{
                        transform:
                          repairsOrder === "before_tax"
                            ? ""
                            : "translateX(100%)",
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
              </div>
            </section>
            <section className="flex min-h-[280px] flex-1 flex-col rounded-xl border border-white/[0.08] bg-surface px-5 pb-2 2xl:px-6">
              <div className="flex shrink-0 items-center gap-2 py-3 2xl:py-5">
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
                  className="wl-input h-11 w-[41%] rounded-lg px-3"
                  aria-label={es ? "Añadir jugadores" : "Add players"}
                  placeholder={
                    es ? "Nombre o pega una lista" : "Name or paste a list"
                  }
                />
                <button
                  type="button"
                  className="wl-btn-secondary flex h-11 items-center gap-1 rounded-lg px-3 text-[12px]"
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
                    className="rounded bg-elevated px-2 py-1 text-zinc-100"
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
              <div className="@container min-h-0 flex-1 overflow-auto scroll-pt-11 motion-safe:scroll-smooth [scrollbar-gutter:stable]">
                <div
                  className={
                    grid +
                    " sticky top-0 z-10 rounded-md bg-inset py-2.5 text-xs font-medium text-zinc-400"
                  }
                >
                  <span className="pl-2">{es ? "Jugador" : "Player"}</span>
                  <span className="pl-2">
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
                          !Number.isInteger(+slots) ||
                          +slots < 1 ||
                          +slots > 200
                        }
                        onClick={() =>
                          setRoster(
                            buildInitialRoster(
                              Array.from(
                                { length: +slots },
                                (_, i) =>
                                  (es ? "Miembro " : "Member ") + (i + 1),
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
                <ul className="divide-y divide-white/[0.06]">
                  {roster.map((p) => {
                    const RoleIcon = roleIcons[p.role];
                    return (
                      <li
                        key={p.id}
                        className="wl-defer [contain-intrinsic-block-size:auto_64px] hover:bg-white/[0.025]"
                      >
                        <div className={grid + " min-h-16"}>
                          <span
                            className="flex min-w-0 items-center gap-2.5 pl-2 text-[15px] font-semibold"
                            title={p.name}
                          >
                            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-elevated text-zinc-200">
                              <RoleIcon size={17} aria-hidden />
                            </span>
                            <span className="truncate">{p.name}</span>
                          </span>
                          <select
                            className="wl-input h-9 rounded-lg px-2 text-[13px] @[650px]:hidden"
                            aria-label={(es ? "Rol de " : "Role of ") + p.name}
                            value={p.role}
                            onChange={(e) => update(p.id, { role: e.target.value as SplitParticipantRole })}
                          >
                            {roles.map((role) => (
                              <option key={role} value={role}>
                                {participantRoleLabel(role, language)}
                              </option>
                            ))}
                          </select>
                          <div
                            role="group"
                            aria-label={p.name}
                            className="hidden items-center gap-0.5 rounded-lg bg-inset p-1 @[650px]:flex"
                          >
                            {roles.map((role) => (
                              <button
                                key={role}
                                type="button"
                                aria-pressed={p.role === role}
                                onClick={() => update(p.id, { role })}
                                className="grow rounded-md border border-transparent px-1 py-2 text-[11.5px] font-medium text-zinc-400 hover:bg-white/[0.06] hover:text-white aria-pressed:border-white/[0.08] aria-pressed:bg-white/10 aria-pressed:text-white 2xl:text-[12px]"
                              >
                                {participantRoleLabel(role, language)}
                              </button>
                            ))}
                          </div>
                          {p.role === "excluded" ? (
                            <span className="pl-2 text-zinc-400">—</span>
                          ) : (
                            <Fine
                              player={p}
                              language={language}
                              onChange={(patch) => update(p.id, patch)}
                            />
                          )}
                          <button
                            type="button"
                            aria-label={(es ? "Quitar " : "Remove ") + p.name}
                            className="rounded-md p-1 text-zinc-400 hover:text-zinc-100"
                            onClick={() =>
                              setRoster(roster.filter((row) => row.id !== p.id))
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                        {p.role !== "excluded" && p.penaltyValue > 0 && (
                          <input
                            className="wl-input my-2 h-11 w-full rounded-md px-3"
                            aria-label={(es ? "Motivo · " : "Reason · ") + p.name}
                            placeholder={
                              es ? "Motivo opcional" : "Optional reason"
                            }
                            value={p.penaltyReason}
                            onChange={(e) =>
                              update(p.id, { penaltyReason: e.target.value })
                            }
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          </fieldset>
          <aside className="flex min-h-0 min-w-0 flex-col border-l border-white/[0.08] bg-surface">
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
