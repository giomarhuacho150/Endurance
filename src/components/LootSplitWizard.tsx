import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Coins,
  Copy,
  Download,
  Image as ImageIcon,
  Minus,
  Plus,
  Trash2,
  UserPlus,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { PandoraShieldMark } from "./TopNav";
import { SilverInput } from "./SilverInput";
import {
  ACTIVITY_PARTY_CAP,
  activityLabel,
  formatSilver,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import {
  receiptLines,
  receiptDeductions,
  copyReceiptImage,
  downloadReceiptPng,
  formatParticipantAdjustment,
  formatReceiptDiscordText,
  generateFolioId,
  participantRoleLabel,
  type FineDestinationMode,
  type ReceiptMissingPlayer,
  type SplitParticipantInputRow,
  type SplitParticipantPayout,
  type SplitParticipantRole,
  type SplitReceiptData,
} from "../lib/splitReceipt";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  ActivityProfile,
  AlbionServer,
  Language,
  PingSplitRecord,
  SavePingSplitPayload,
  RepairsOrder,
  RoleBonus,
} from "../types/pandora";

export type MissingPlayerAlert = ReceiptMissingPlayer;
export type SplitCardData = SplitReceiptData;

interface ExtendedSplitMetadataV2 {
  version: 2;
  totalDeductions?: number;
  guildTax?: number;
  uncoveredExpenses?: number;
  repairsOrder?: RepairsOrder;
  scoutPct?: number;
  folioId?: string;
  server?: AlbionServer;
  missingPlayers: MissingPlayerAlert[];
  fineDestination?: FineDestinationMode;
  totalPenaltiesSilver?: number;
  penaltiesToGuildBank?: number;
  penaltiesRedistributed?: number;
  participants?: SplitParticipantPayout[];
}

function parseExtendedSplitMeta(raw: string): ExtendedSplitMetadataV2 | null {
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      parsed.version === 2
    ) {
      const missingPlayers = Array.isArray(parsed.missingPlayers)
        ? parsed.missingPlayers.filter(
            (item: unknown): item is MissingPlayerAlert =>
              Boolean(item) &&
              typeof (item as MissingPlayerAlert).playerName === "string" &&
              typeof (item as MissingPlayerAlert).missingCount === "number",
          )
        : [];
      const participants = Array.isArray(parsed.participants)
        ? (parsed.participants as SplitParticipantPayout[])
        : [];
      return {
        version: 2,
        scoutPct: parsed.scoutPct,
        repairsOrder: parsed.repairsOrder,
        uncoveredExpenses: parsed.uncoveredExpenses,
        guildTax: parsed.guildTax,
        totalDeductions: parsed.totalDeductions,
        folioId:
          typeof parsed.folioId === "string" ? parsed.folioId : undefined,
        server: parsed.server as AlbionServer | undefined,
        missingPlayers,
        fineDestination:
          parsed.fineDestination === "guild_bank"
            ? "guild_bank"
            : "redistribute",
        totalPenaltiesSilver: Number(parsed.totalPenaltiesSilver) || 0,
        penaltiesToGuildBank: Number(parsed.penaltiesToGuildBank) || 0,
        penaltiesRedistributed: Number(parsed.penaltiesRedistributed) || 0,
        participants,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseMissingPlayersJson(raw: string): MissingPlayerAlert[] {
  const v2 = parseExtendedSplitMeta(raw);
  if (v2) return v2.missingPlayers;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MissingPlayerAlert =>
        Boolean(item) &&
        typeof item.playerName === "string" &&
        typeof item.missingCount === "number",
    );
  } catch {
    return [];
  }
}

export function pingRecordToCardData(record: PingSplitRecord): SplitCardData {
  const v2 = parseExtendedSplitMeta(record.missing_players_json);
  return {
    folioId: v2?.folioId || generateFolioId(record.id),
    server: v2?.server,
    title: record.title,
    activity: record.activity_type,
    utcStamp: record.utc_stamp,
    totalDeductions: v2?.totalDeductions,
    guildTax: v2?.guildTax,
    uncoveredExpenses: v2?.uncoveredExpenses,
    repairsOrder: v2?.repairsOrder,
    scoutPct: v2?.scoutPct,
    gross: record.gross_silver,
    repair: record.bank_repair_silver,
    netAfterRepair: record.net_chest_silver,
    players: record.participants_count,
    partyCap: record.party_cap,
    callerPct: record.caller_pct,
    callerSilver: record.caller_silver,
    activeScouts: record.scout_count,
    scoutsTotalSilver: record.scouts_total_silver,
    perScoutSilver: record.per_scout_silver,
    distributable: record.distributable_silver,
    perPerson: record.per_person_silver,
    missingPlayers: v2
      ? v2.missingPlayers
      : parseMissingPlayersJson(record.missing_players_json),
    fineDestination: v2?.fineDestination,
    totalPenaltiesSilver: v2?.totalPenaltiesSilver,
    penaltiesToGuildBank: v2?.penaltiesToGuildBank,
    penaltiesRedistributed: v2?.penaltiesRedistributed,
    participants: v2?.participants,
  };
}

/**
 * Controlled numeric input with a local string draft while focused so users can freely
 * clear the field and type any digit or decimal without snapping back to min.
 */
function NumericDraftInput({
  value,
  onChange,
  min,
  max,
  allowDecimal = false,
  autoFocus = false,
  className = "",
  ariaLabel,
  placeholder,
}: {
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  allowDecimal?: boolean;
  autoFocus?: boolean;
  className?: string;
  ariaLabel?: string;
  placeholder?: string;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string>(() => String(value));

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  function clampNumber(rawStr: string): number {
    const normalized = rawStr.trim().replace(",", ".");
    if (!normalized || normalized === ".") return min;
    const parsed = allowDecimal
      ? Number.parseFloat(normalized)
      : Number.parseInt(normalized, 10);
    if (!Number.isFinite(parsed)) return min;
    const bounded = Math.min(max, Math.max(min, parsed));
    return allowDecimal ? Math.round(bounded * 100) / 100 : Math.trunc(bounded);
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    const pattern = allowDecimal ? /^\d*[.,]?\d*$/ : /^\d*$/;
    if (!pattern.test(raw)) return;
    setDraft(raw);

    const normalized = raw.trim().replace(",", ".");
    if (normalized === "" || normalized === ".") {
      return;
    }
    const parsed = allowDecimal
      ? Number.parseFloat(normalized)
      : Number.parseInt(normalized, 10);
    if (Number.isFinite(parsed)) {
      const clampedPreview = Math.min(max, Math.max(min, parsed));
      onChange(
        allowDecimal
          ? Math.round(clampedPreview * 100) / 100
          : Math.trunc(clampedPreview),
      );
    }
  }

  function handleFocus(e: React.FocusEvent<HTMLInputElement>) {
    setFocused(true);
    setDraft(String(value));
    const el = e.currentTarget;
    requestAnimationFrame(() => el.select());
  }

  function handleBlur() {
    const committed = clampNumber(draft);
    onChange(committed);
    setDraft(String(committed));
    setFocused(false);
  }

  return (
    <input
      type="text"
      inputMode={allowDecimal ? "decimal" : "numeric"}
      autoComplete="off"
      spellCheck={false}
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={focused ? draft : String(value)}
      onFocus={handleFocus}
      onChange={handleChange}
      onBlur={handleBlur}
      className={className}
    />
  );
}

/**
 * Executive Guild Settlement Sheet (Liquidación de Reparto) on-screen card.
 */
export function SplitSummaryCard({
  data,
  language,
}: {
  data: SplitCardData;
  language: Language;
}) {
  const isEs = language === "es";
  const silverUnit = isEs ? "plata" : "silver";
  const displayTitle =
    data.title.trim() || activityLabel(data.activity, language);
  const folio =
    data.folioId || generateFolioId(`${data.title}-${data.utcStamp}`);
  const srvLabel = data.server ? serverLabel(data.server, language) : null;
  const partyDisplay =
    data.partyCap !== null
      ? `${data.players}/${data.partyCap}`
      : `${data.players}`;
  const participants = data.participants ?? [];
  const totalDeductions = receiptDeductions(data);
  const ledger = receiptLines(data, language);

  return (
    <div className="relative overflow-hidden rounded-xl border border-white/[0.1] bg-[#111113] shadow-[0_18px_48px_rgba(0,0,0,0.62)]">
      {/* Executive Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] bg-[#0D0D10] px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <PandoraShieldMark size={32} />
          <div className="min-w-0">
            <div className="text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">
              {isEs ? "Liquidación de Reparto" : "Guild Settlement Sheet"}
            </div>
            <h4 className="mt-0.5 truncate text-[17px] font-bold tracking-tight text-white">
              {displayTitle}
            </h4>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-zinc-400">
              <span className="font-medium text-zinc-300">
                {activityLabel(data.activity, language)}
              </span>
              {srvLabel && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span>{srvLabel}</span>
                </>
              )}
              <span className="text-zinc-600">·</span>
              <span className="tabular-nums">{data.utcStamp}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="code-mono rounded-md border border-white/[0.12] bg-[#161619] px-2.5 py-1 text-[12px] font-semibold text-zinc-200">
            {folio}
          </span>
          <span className="tabular-nums text-[11.5px] text-zinc-500">
            {partyDisplay}{" "}
            {data.players === 1
              ? isEs
                ? "persona"
                : "player"
              : isEs
                ? "personas"
                : "players"}
          </span>
        </div>
      </div>

      <div className="space-y-4 p-5">
        {/* Structured 4-Metric Strip with Crisp Hairline Dividers */}
        <div className="grid grid-cols-2 divide-y divide-white/[0.08] overflow-hidden rounded-lg border border-white/[0.08] bg-[#161619] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-3.5 py-3">
            <div className="text-[11px] font-medium text-zinc-400">
              {isEs ? "Cofre bruto" : "Gross chest"}
            </div>
            <div className="font-display tabular-nums mt-1 truncate text-[16px] font-bold text-zinc-100">
              {formatSilver(data.gross, language)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-zinc-500">
              {silverUnit}
            </div>
          </div>

          <div className="px-3.5 py-3">
            <div className="text-[11px] font-medium text-zinc-400">
              {isEs ? "Deducciones" : "Deductions"}
            </div>
            <div
              className={`font-display tabular-nums mt-1 truncate text-[16px] font-bold ${
                totalDeductions > 0 ? "text-[#D9535F]" : "text-zinc-400"
              }`}
            >
              {totalDeductions > 0
                ? `-${formatSilver(totalDeductions, language)}`
                : "0"}
            </div>
            <div className="mt-0.5 truncate text-[10.5px] text-zinc-500">
              {totalDeductions > 0
                ? isEs
                  ? "gastos / impuesto / multas"
                  : "fees / tax / fines"
                : isEs
                  ? "sin deducciones"
                  : "none"}
            </div>
          </div>

          <div className="px-3.5 py-3">
            <div className="text-[11px] font-medium text-zinc-400">
              {isEs ? "Neto repartible" : "Net distributable"}
            </div>
            <div className="font-display tabular-nums mt-1 truncate text-[16px] font-bold text-zinc-100">
              {formatSilver(data.distributable, language)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-zinc-500">
              {silverUnit}
            </div>
          </div>

          <div className="px-3.5 py-3">
            <div className="text-[11px] font-medium text-zinc-400">
              {isEs ? "Pago base / persona" : "Base payout / player"}
            </div>
            <div className="font-display tabular-nums mt-1 truncate text-[17px] font-bold text-[#D4B475]">
              {formatSilver(data.perPerson, language)}
            </div>
            <div className="tabular-nums mt-0.5 text-[10.5px] text-zinc-500">
              {data.players}{" "}
              {data.players === 1
                ? isEs
                  ? "jugador"
                  : "player"
                : isEs
                  ? "jugadores"
                  : "players"}
            </div>
          </div>
        </div>

        {ledger.length > 0 && (
          <dl className="divide-y divide-white/[0.06] text-[12.5px]">
            {ledger.map(({ label, value, tone }) => (
              <div
                key={label}
                className="flex items-center justify-between gap-3 py-2"
              >
                <dt className="text-zinc-400">{label}</dt>
                <dd
                  className={`tabular-nums font-medium ${tone === "amber" ? "text-[#D4B475]" : "text-[#D9535F]"}`}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {/* Individual Payouts Breakdown Table (when participants exist) */}
        {participants.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold tracking-wider text-zinc-400 uppercase">
                {isEs
                  ? "Desglose individual de pagos"
                  : "Individual payout breakdown"}
              </span>
              {(data.totalPenaltiesSilver ?? 0) > 0 && (
                <span className="text-[11.5px] text-zinc-500">
                  {data.fineDestination === "guild_bank"
                    ? isEs
                      ? "Multas al banco del gremio"
                      : "Fines to guild bank"
                    : isEs
                      ? "Multas redistribuidas entre el resto"
                      : "Fines redistributed to party"}
                </span>
              )}
            </div>

            <div className="max-h-[270px] overflow-y-auto rounded-lg border border-white/[0.08] bg-[#0D0D10]">
              <table className="w-full text-left text-[12.5px]">
                <thead className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#141417] text-[11px] font-semibold text-zinc-400">
                  <tr>
                    <th className="px-3.5 py-2">
                      {isEs ? "Jugador" : "Player"}
                    </th>
                    <th className="px-2.5 py-2">{isEs ? "Rol" : "Role"}</th>
                    {data.totalDeductions !== undefined && (
                      <th className="px-2.5 py-2 text-right">Base</th>
                    )}
                    <th className="px-2.5 py-2">
                      {isEs ? "Ajuste / Motivo" : "Adjustment / Reason"}
                    </th>
                    <th className="px-3.5 py-2 text-right">
                      {isEs ? "Pago final" : "Final payout"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {participants.map((p, idx) => {
                    const adjText = formatParticipantAdjustment(p, language);
                    return (
                      <tr
                        key={`${p.name}-${idx}`}
                        className="hover:bg-white/[0.02]"
                      >
                        <td className="px-3.5 py-2 font-medium text-zinc-100">
                          {p.name}
                        </td>
                        <td className="px-2.5 py-2 text-zinc-400">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                              p.role === "caller" || p.role === "scout"
                                ? "border-white/[0.14] bg-[#161619] text-zinc-200"
                                : "border-white/[0.06] bg-transparent text-zinc-400"
                            }`}
                          >
                            {participantRoleLabel(p.role, language)}
                          </span>
                        </td>
                        {data.totalDeductions !== undefined && (
                          <td className="px-2.5 py-2 text-right tabular-nums">
                            {formatSilver(p.basePayout, language)}
                          </td>
                        )}
                        <td
                          className={`px-2.5 py-2 text-[12px] ${
                            p.penaltySilver > 0
                              ? "text-[#D9535F]"
                              : p.bonusSilver > 0 || p.roleBonusSilver
                                ? "text-[#52B788]"
                                : "text-zinc-500"
                          }`}
                        >
                          {adjText}
                        </td>
                        <td
                          className={`tabular-nums px-3.5 py-2 text-right font-semibold ${
                            p.finalPayout === 0
                              ? "text-zinc-500"
                              : "text-zinc-100"
                          }`}
                        >
                          {formatSilver(p.finalPayout, language)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Missing Items Warning inside receipt when applicable */}
        {data.missingPlayers.length > 0 && (
          <div className="flex items-start gap-2.5 rounded-lg border border-[#D9535F]/30 bg-[#D9535F]/[0.08] px-3.5 py-2.5 text-[12px] text-zinc-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D9535F]" />
            <div className="min-w-0 leading-snug">
              <span className="font-semibold text-[#D9535F]">
                {isEs
                  ? "Faltan objetos por devolver:"
                  : "Pending item returns:"}{" "}
              </span>
              <span>
                {data.missingPlayers
                  .map((m) => `${m.playerName} (${m.missingCount})`)
                  .join(" · ")}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Footer Seal */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0D0D10] px-5 py-2.5 text-[11.5px] text-zinc-500">
        <span>
          {isEs
            ? "Pandora · Comprobante de transparencia"
            : "Pandora · Transparency receipt"}
        </span>
        <span className="code-mono">
          {folio} · {data.utcStamp}
        </span>
      </div>
    </div>
  );
}

export function ReceiptExportActions({
  data,
  language,
  disabled = false,
  onNotify,
  onBeforeExport,
}: {
  data: SplitCardData;
  language: Language;
  disabled?: boolean;
  onNotify: (msg: string) => void;
  onBeforeExport?: () => Promise<void> | void;
}) {
  const isEs = language === "es";
  const [copiedText, setCopiedText] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  async function handleDownloadPng() {
    const ok = await downloadReceiptPng(data, language);
    if (ok) {
      setDownloaded(true);
      onNotify(
        isEs ? "Comprobante PNG descargado." : "PNG receipt downloaded.",
      );
      setTimeout(() => setDownloaded(false), 1800);
    }
    await onBeforeExport?.();
  }

  async function handleCopyImage() {
    const ok = await copyReceiptImage(data, language);
    if (ok) {
      setCopiedImg(true);
      onNotify(
        isEs ? "Imagen copiada al portapapeles." : "Receipt image copied.",
      );
      setTimeout(() => setCopiedImg(false), 1800);
    } else {
      onNotify(
        isEs
          ? "No se pudo copiar la imagen al portapapeles. Usa Descargar comprobante (PNG)."
          : "Could not copy image to clipboard. Use Download receipt (PNG).",
      );
    }
    await onBeforeExport?.();
  }

  async function handleCopyDiscordText() {
    const ok = await copyToClipboard(formatReceiptDiscordText(data, language));
    if (ok) {
      setCopiedText(true);
      onNotify(
        isEs
          ? "Texto para Discord copiado."
          : "Discord transparency text copied.",
      );
      setTimeout(() => setCopiedText(false), 1800);
    }
    await onBeforeExport?.();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={() => void handleDownloadPng()}
        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[12.5px]"
      >
        {downloaded ? (
          <Check className="h-3.5 w-3.5 text-[#52B788]" />
        ) : (
          <Download className="h-3.5 w-3.5 text-zinc-400" />
        )}
        <span>
          {isEs ? "Descargar comprobante (PNG)" : "Download receipt (PNG)"}
        </span>
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => void handleCopyImage()}
        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[12.5px]"
      >
        {copiedImg ? (
          <Check className="h-3.5 w-3.5 text-[#52B788]" />
        ) : (
          <ImageIcon className="h-3.5 w-3.5 text-zinc-400" />
        )}
        <span>{isEs ? "Copiar imagen" : "Copy image"}</span>
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => void handleCopyDiscordText()}
        className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12.5px]"
      >
        {copiedText ? (
          <Check className="h-3.5 w-3.5 text-[#08080A]" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
        <span>{isEs ? "Copiar texto para Discord" : "Copy Discord text"}</span>
      </button>
    </div>
  );
}

interface LootSplitWizardProps {
  open: boolean;
  language: Language;
  server?: AlbionServer;
  contentTitle: string;
  activity: ActivityProfile;
  initialChestSilver: number;
  initialParticipants: number;
  initialParticipantNames?: string[];
  missingPlayers: MissingPlayerAlert[];
  onClose: () => void;
  onNotify: (msg: string) => void;
  onSplitSaved?: (record: PingSplitRecord) => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5;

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
      id: `p-${out.length + 1}-${key}`,
      name: clean,
      role: "member",
      penaltyKind: "none",
      penaltyValue: 0,
      penaltyReason: "",
    });
  }
  return out;
}

const PENALTY_PCT_PRESETS = [25, 50, 100] as const;

export function LootSplitWizard({
  open,
  language,
  server,
  contentTitle,
  activity,
  initialChestSilver,
  initialParticipants,
  initialParticipantNames,
  missingPlayers,
  onClose,
  onNotify,
  onSplitSaved,
}: LootSplitWizardProps) {
  const t = TEXT[language];
  const isEs = language === "es";
  const silverUnit = isEs ? "plata" : "silver";
  const partyCap = ACTIVITY_PARTY_CAP[activity];

  const [recordId] = useState<string>(() => createSplitId());
  const [folioId] = useState<string>(() => generateFolioId(recordId));
  const [step, setStep] = useState<WizardStep>(1);
  const [chestSilver, setChestSilver] = useState<number>(
    Math.max(0, Math.trunc(initialChestSilver)),
  );
  const [bankRepair, setBankRepair] = useState<number>(0);
  const [showRepairInput, setShowRepairInput] = useState(false);

  const [roster, setRoster] = useState<SplitParticipantInputRow[]>(() =>
    buildInitialRoster(initialParticipantNames),
  );
  const [rosterExpanded, setRosterExpanded] = useState<boolean>(() =>
    Boolean(initialParticipantNames && initialParticipantNames.length > 0),
  );
  const [newPlayerDraft, setNewPlayerDraft] = useState("");
  const [bulkPasteOpen, setBulkPasteOpen] = useState(false);
  const [bulkPasteText, setBulkPasteText] = useState("");
  const [fineDestination, setFineDestination] =
    useState<FineDestinationMode>("redistribute");

  const [peopleCount, setPeopleCount] = useState<number>(
    Math.max(1, roster.length || initialParticipants || partyCap || 10),
  );

  const [callerBonus, setCallerBonus] = useState<RoleBonus>({
    kind: "percent",
    bps: 0,
  });
  const [scoutBonus, setScoutBonus] = useState<RoleBonus>({
    kind: "fixed",
    amount_silver: 0,
  });
  const [guildTaxPct, setGuildTaxPct] = useState(0);
  const [repairsOrder, setRepairsOrder] = useState<RepairsOrder>("before_tax");
  const [cardData, setCardData] = useState<SplitCardData | null>(null);
  const [calculating, setCalculating] = useState(false);
  const [splitError, setSplitError] = useState("");

  const [utcStamp] = useState<string>(() => formatUtcStamp(new Date()));
  const [saving, setSaving] = useState(false);

  const savedSignatureRef = useRef<string | null>(null);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);

  const includedNamedCount = useMemo(
    () => roster.filter((row) => row.role !== "excluded").length,
    [roster],
  );
  const excludedNamedCount = roster.length - includedNamedCount;
  const minParticipants = roster.length ? includedNamedCount : 1;
  const effectiveTotalParticipants = Math.min(
    200,
    Math.max(minParticipants, peopleCount),
  );
  const unnamedMembersCount = Math.max(
    0,
    effectiveTotalParticipants - includedNamedCount,
  );

  if (!open) return null;

  function addSinglePlayer() {
    const clean = newPlayerDraft.trim();
    if (!clean) return;
    setRoster((prev) => {
      const existing = prev.find(
        (p) => p.name.toLowerCase() === clean.toLowerCase(),
      );
      if (existing) {
        if (existing.role === "excluded") {
          const next = prev.map((p) =>
            p.id === existing.id ? { ...p, role: "member" as const } : p,
          );
          const nextIncluded = next.filter((p) => p.role !== "excluded").length;
          setPeopleCount((curr) => Math.min(200, Math.max(curr, nextIncluded)));
          return next;
        }
        return prev;
      }
      const next: SplitParticipantInputRow[] = [
        ...prev,
        {
          id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: clean,
          role: "member",
          penaltyKind: "none",
          penaltyValue: 0,
          penaltyReason: "",
        },
      ];
      const nextIncluded = next.filter((p) => p.role !== "excluded").length;
      setPeopleCount((curr) => Math.min(200, Math.max(curr, nextIncluded)));
      return next;
    });
    setNewPlayerDraft("");
  }

  function applyBulkPaste() {
    const tokens = bulkPasteText
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (tokens.length === 0) {
      setBulkPasteOpen(false);
      return;
    }
    setRoster((prev) => {
      const seen = new Set(prev.map((p) => p.name.toLowerCase()));
      const additions: SplitParticipantInputRow[] = [];
      for (const tok of tokens) {
        const key = tok.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        additions.push({
          id: `p-${Date.now()}-${additions.length}-${key}`,
          name: tok,
          role: "member",
          penaltyKind: "none",
          penaltyValue: 0,
          penaltyReason: "",
        });
      }
      const next = [...prev, ...additions];
      const nextIncluded = next.filter((p) => p.role !== "excluded").length;
      if (nextIncluded > 0) {
        setPeopleCount((curr) => Math.min(200, Math.max(curr, nextIncluded)));
      }
      return next;
    });
    setBulkPasteText("");
    setBulkPasteOpen(false);
  }

  function toggleParticipantIncluded(id: string) {
    const target = roster.find((row) => row.id === id);
    if (!target) return;
    const include = target.role === "excluded";
    updateParticipant(id, { role: include ? "member" : "excluded" });
    setPeopleCount(
      Math.min(
        200,
        Math.max(0, effectiveTotalParticipants + (include ? 1 : -1)),
      ),
    );
  }

  function includeAllParticipants() {
    setRoster(
      roster.map((row) =>
        row.role === "excluded" ? { ...row, role: "member" } : row,
      ),
    );
    setPeopleCount(
      Math.min(200, effectiveTotalParticipants + excludedNamedCount),
    );
  }

  function updateParticipant(
    id: string,
    patch: Partial<SplitParticipantInputRow>,
  ) {
    setRoster((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }

  function removeParticipant(id: string) {
    setRoster((prev) => {
      const prevIncluded = prev.filter((r) => r.role !== "excluded").length;
      const target = prev.find((r) => r.id === id);
      const next = prev.filter((row) => row.id !== id);
      const nextIncluded = next.filter((r) => r.role !== "excluded").length;
      // Only shrink headcount when user was in 1:1 auto-roster mode (no extra unnamed members)
      if (target && target.role !== "excluded") {
        setPeopleCount((curr) =>
          curr === prevIncluded ? Math.max(1, nextIncluded) : curr,
        );
      }
      return next;
    });
  }

  async function showReceipt() {
    const rows: SplitParticipantInputRow[] = [...roster];
    for (let i = 1; i <= unnamedMembersCount; i++) {
      rows.push({
        id: "anonymous-" + i,
        name: (isEs ? "Miembro " : "Member ") + i,
        role: "member",
        penaltyKind: "none",
        penaltyValue: 0,
        penaltyReason: "",
      });
    }
    savedSignatureRef.current = null;
    setCalculating(true);
    setSplitError("");
    try {
      const { result } = await api.calculateSplit(
        {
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
          participants: rows.map((row) => ({
            player_name: row.name,
            role: row.role,
            pay_mode: {
              kind: "weighted_share",
              weight_bps: 10_000,
              minutes_played: 1,
            },
            fines:
              row.penaltyKind === "none"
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
        },
        language,
        false,
      );
      setCardData({
        folioId,
        server,
        title: contentTitle.trim() || activityLabel(activity, language),
        activity,
        utcStamp,
        partyCap,
        missingPlayers,
        repairsOrder,
        gross: result.effective_gross_silver,
        repair: result.expenses_total_silver,
        guildTax: result.guild_tax_silver,
        uncoveredExpenses: result.uncovered_expenses_silver,
        totalDeductions: result.total_deductions_silver,
        netAfterRepair: result.net_after_expenses_silver,
        players: effectiveTotalParticipants,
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
          penaltyKind: rows[i].penaltyKind,
          penaltyValue: rows[i].penaltyValue,
          penaltyReason: rows[i].penaltyReason,
          bonusSilver: p.fine_bonus_silver,
          finalPayout: p.net_payout_silver,
        })),
      });
      setStep(5);
    } catch (error) {
      setSplitError(
        isEs
          ? String(error)
          : "Cannot calculate the split. Check the available silver and role bonuses.",
      );
    } finally {
      setCalculating(false);
    }
  }

  function buildSavePayload(
    summary: SplitCardData,
    discordMarkdown: string,
  ): SavePingSplitPayload {
    const metadataEnvelope: ExtendedSplitMetadataV2 = {
      version: 2,
      guildTax: summary.guildTax,
      uncoveredExpenses: summary.uncoveredExpenses,
      repairsOrder: summary.repairsOrder,
      scoutPct: summary.scoutPct,
      totalDeductions: summary.totalDeductions,
      folioId,
      server,
      missingPlayers,
      fineDestination: summary.fineDestination,
      totalPenaltiesSilver: summary.totalPenaltiesSilver,
      penaltiesToGuildBank: summary.penaltiesToGuildBank,
      penaltiesRedistributed: summary.penaltiesRedistributed,
      participants: summary.participants,
    };

    return {
      id: recordId,
      title: contentTitle.trim() || activityLabel(activity, language),
      activity_type: activity,
      utc_stamp: utcStamp,
      gross_silver: summary.gross,
      bank_repair_silver: summary.repair,
      net_chest_silver: summary.netAfterRepair,
      participants_count: summary.players,
      party_cap: partyCap,
      caller_pct: summary.callerPct,
      caller_silver: summary.callerSilver,
      scout_count: summary.activeScouts,
      scouts_total_silver: summary.scoutsTotalSilver,
      per_scout_silver: summary.perScoutSilver,
      distributable_silver: summary.distributable,
      per_person_silver: summary.perPerson,
      missing_players_json: JSON.stringify(metadataEnvelope),
      discord_markdown: discordMarkdown,
    };
  }

  async function persistSplitOnce(): Promise<void> {
    if (!cardData || cardData.gross <= 0) return;

    const discordMarkdown = formatReceiptDiscordText(cardData, language);
    const payload = buildSavePayload(cardData, discordMarkdown);
    const signature = JSON.stringify(payload);

    if (savedSignatureRef.current === signature) {
      return;
    }
    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
      if (savedSignatureRef.current === signature) return;
    }

    const task = (async () => {
      setSaving(true);
      try {
        const saved = await api.savePingSplit(payload);
        savedSignatureRef.current = signature;
        onSplitSaved?.(saved);
      } catch {
        onNotify(isEs ? "No se pudo guardar el reparto." : "Could not save this split.");
      } finally {
        setSaving(false);
        inFlightSaveRef.current = null;
      }
    })();

    inFlightSaveRef.current = task;
    await task;
  }

  async function handleDone() {
    await persistSplitOnce();
    if (savedSignatureRef.current) onClose();
  }

  const stepProgress = step === 5 ? 4 : step;
  const repairExceedsChest = chestSilver > 0 && bankRepair > chestSilver;
  const hasAnyPenalties = roster.some(
    (p) =>
      p.role !== "excluded" && p.penaltyKind !== "none" && p.penaltyValue > 0,
  );
  const role = step === 3 ? "caller" : "scout";
  const marked = roster.filter((p) => p.role === role);
  const bonus = step === 3 ? callerBonus : scoutBonus;
  const setBonus = step === 3 ? setCallerBonus : setScoutBonus;
  const wideModal = step === 5 || (step === 2 && rosterExpanded);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className={`wl-modal-surface wl-animate-card relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-xl transition-[max-width] duration-150 ${
          wideModal ? "max-w-[780px]" : "max-w-[540px]"
        }`}
      >
        {/* Top Bar */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Coins className="h-4 w-4 text-zinc-400" />
            <span className="text-[14px] font-semibold text-zinc-100">
              {step === 5
                ? isEs
                  ? "Comprobante de reparto"
                  : "Loot split receipt"
                : t.splitLootBtn}
            </span>
            {step < 5 && (
              <span className="tabular-nums rounded border border-white/[0.09] bg-white/[0.05] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                {step}/4
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step Progress Bar */}
        {step < 5 && (
          <div className="grid shrink-0 grid-cols-4 gap-1 px-5 pt-3">
            {[1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className={`h-1 rounded-full transition-colors duration-200 ${
                  idx <= stepProgress ? "bg-zinc-100" : "bg-white/[0.08]"
                }`}
              />
            ))}
          </div>
        )}

        {/* Step Body (scrollable when roster or receipt is tall) */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6">
          {/* STEP 1: Chest Silver + Optional Bank Repair */}
          {step === 1 && (
            <div className="space-y-4">
              <h3 className="text-[17px] font-semibold tracking-tight text-zinc-50">
                {isEs
                  ? "¿Cuánto dinero hay en el cofre?"
                  : "How much silver is in the chest?"}
              </h3>

              <div>
                <SilverInput
                  value={chestSilver}
                  onChange={setChestSilver}
                  language={language}
                  autoFocus
                  suffixLabel={silverUnit}
                  suffixClassName="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-[12px] font-semibold text-zinc-300"
                  className="wl-input font-display tabular-nums w-full rounded-lg py-3 pr-20 pl-4 text-[22px] font-bold text-[#D4B475]"
                  ariaLabel={isEs ? "Plata en el cofre" : "Silver in chest"}
                />
              </div>

              {/* Optional Bank Repair */}
              <div className="rounded-lg border border-white/[0.08] bg-[#0D0D10] p-3">
                {!showRepairInput && bankRepair === 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowRepairInput(true)}
                    className="flex w-full items-center justify-between text-left text-[13px] font-medium text-zinc-300 transition-colors hover:text-zinc-50"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Wrench className="h-3.5 w-3.5 text-zinc-400" />
                      {isEs
                        ? "Añadir reparación del banco (opcional)"
                        : "Add bank repair cost (optional)"}
                    </span>
                    <Plus className="h-4 w-4" />
                  </button>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-100">
                        <Wrench className="h-3.5 w-3.5 text-zinc-400" />
                        {isEs ? "Reparación del banco" : "Bank repair"}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setBankRepair(0);
                          setShowRepairInput(false);
                        }}
                        className="text-[12px] text-zinc-300 transition-colors hover:text-zinc-50"
                      >
                        {isEs ? "Quitar" : "Clear"}
                      </button>
                    </div>

                    <SilverInput
                      value={bankRepair}
                      onChange={setBankRepair}
                      language={language}
                      suffixLabel={silverUnit}
                      className="wl-input tabular-nums w-full rounded-lg py-2 pr-16 pl-3.5 text-[15px] font-bold text-zinc-50"
                      ariaLabel={isEs ? "Reparación del banco" : "Bank repair"}
                    />

                    {repairExceedsChest && (
                      <p className="text-[12px] text-[#D9535F]">
                        {isEs
                          ? "La reparación supera el cofre; el cofre neto quedará en 0."
                          : "Repair exceeds the chest value; net chest will be 0."}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <label className="flex items-center justify-between gap-3 text-[13px]">
                {isEs ? "Impuesto del gremio (%)" : "Guild tax (%)"}
                <NumericDraftInput
                  value={guildTaxPct}
                  onChange={setGuildTaxPct}
                  min={0}
                  max={100}
                  allowDecimal
                  className="wl-input w-24 rounded-md px-3 py-2 tabular-nums"
                />
              </label>
              <label className="flex items-center justify-between gap-3 text-[13px]">
                {isEs ? "Reparaciones" : "Repairs"}
                <select
                  value={repairsOrder}
                  onChange={(e) =>
                    setRepairsOrder(e.target.value as RepairsOrder)
                  }
                  className="wl-input rounded-md px-3 py-2"
                >
                  <option value="before_tax">
                    {isEs ? "Antes del impuesto" : "Before tax"}
                  </option>
                  <option value="after_tax">
                    {isEs ? "Después del impuesto" : "After tax"}
                  </option>
                </select>
              </label>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={chestSilver <= 0}
                  onClick={() => setStep(2)}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <span>{isEs ? "Siguiente" : "Next"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: Headcount + Optional Participant Roster, Roles & Penalties */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[17px] font-semibold tracking-tight text-zinc-50">
                  {isEs
                    ? "¿Cuántas personas son?"
                    : "How many people are splitting?"}
                </h3>
                {roster.length > 0 && (
                  <div className="tabular-nums flex flex-wrap items-center gap-1.5 text-[11.5px]">
                    <span className="rounded border border-white/[0.1] bg-[#161619] px-2 py-0.5 font-medium text-zinc-200">
                      {includedNamedCount} {isEs ? "en lista" : "named"}
                      {unnamedMembersCount > 0 && (
                        <span className="text-zinc-400">
                          {" "}
                          · +{unnamedMembersCount}{" "}
                          {isEs ? "estándar" : "standard"}
                        </span>
                      )}
                    </span>
                    {excludedNamedCount > 0 && (
                      <span className="rounded border border-white/[0.07] bg-[#0D0D10] px-2 py-0.5 font-medium text-zinc-500">
                        {excludedNamedCount}{" "}
                        {isEs
                          ? excludedNamedCount === 1
                            ? "excluido"
                            : "excluidos"
                          : "excluded"}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Responsive Headcount Stepper (always interactive, enforces >= includedNamedCount) */}
              <div className="flex items-center justify-center gap-4 py-1">
                <button
                  type="button"
                  disabled={effectiveTotalParticipants <= minParticipants}
                  onClick={() =>
                    setPeopleCount((n) => Math.max(minParticipants, n - 1))
                  }
                  aria-label={isEs ? "Quitar participante" : "Decrease count"}
                  className="wl-btn-secondary flex h-10 w-10 items-center justify-center rounded-lg disabled:opacity-35"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#0D0D10] px-5 py-1.5">
                  <Users className="h-4 w-4 text-zinc-400" />
                  <NumericDraftInput
                    value={effectiveTotalParticipants}
                    onChange={(next) =>
                      setPeopleCount(
                        Math.min(200, Math.max(minParticipants, next)),
                      )
                    }
                    min={minParticipants}
                    max={200}
                    ariaLabel={
                      isEs ? "Número de personas" : "Number of participants"
                    }
                    className="tabular-nums w-14 bg-transparent text-center text-[24px] font-bold text-zinc-50 outline-none"
                  />
                  {partyCap !== null && (
                    <span className="tabular-nums text-[14px] font-semibold text-zinc-400">
                      / {partyCap}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={effectiveTotalParticipants >= 200}
                  onClick={() =>
                    setPeopleCount((n) =>
                      Math.min(200, Math.max(minParticipants, n) + 1),
                    )
                  }
                  aria-label={isEs ? "Añadir participante" : "Increase count"}
                  className="wl-btn-secondary flex h-10 w-10 items-center justify-center rounded-lg disabled:opacity-35"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>

              <div className="flex flex-wrap justify-center gap-2">
                {[4, 5, 7, 10, 15, 20].map((preset) => {
                  const belowMin = preset < minParticipants;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={belowMin}
                      onClick={() => setPeopleCount(preset)}
                      className={`tabular-nums rounded-lg border px-3.5 py-1 text-[12.5px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-30 ${
                        effectiveTotalParticipants === preset
                          ? "border-white/30 bg-zinc-50 text-[#08080A]"
                          : "border-white/[0.1] bg-[#161619] text-zinc-200 hover:text-zinc-50"
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>

              {/* Smart Roster & Individual Adjustments Section */}
              <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#0D0D10]">
                <button
                  type="button"
                  onClick={() => setRosterExpanded((prev) => !prev)}
                  aria-expanded={rosterExpanded}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03]"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-zinc-100">
                      {isEs
                        ? "Participantes y ajustes (opcional)"
                        : "Participants & adjustments (optional)"}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-500">
                      {roster.length > 0
                        ? isEs
                          ? `${includedNamedCount} incluidos de ${roster.length} · desmarca a quien no participó o aplica multas`
                          : `${includedNamedCount} of ${roster.length} included · uncheck anyone chilling or apply fines`
                        : isEs
                          ? "Añade nombres puntuales para roles o multas sin perder el total del grupo."
                          : "Add specific names for roles or fines while keeping your total party count."}
                    </div>
                  </div>
                  {rosterExpanded ? (
                    <ChevronUp className="h-4 w-4 shrink-0 text-zinc-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
                  )}
                </button>

                {rosterExpanded && (
                  <div className="space-y-3 border-t border-white/[0.07] p-4">
                    {/* Add Player Row + Quick Bulk Paste + Include All / Clear */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex min-w-[200px] flex-1 items-center gap-1.5">
                        <input
                          value={newPlayerDraft}
                          onChange={(e) => setNewPlayerDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addSinglePlayer();
                            }
                          }}
                          placeholder={
                            isEs ? "Nombre del jugador..." : "Player name..."
                          }
                          className="wl-input flex-1 rounded-md px-3 py-1.5 text-[12.5px]"
                        />
                        <button
                          type="button"
                          onClick={addSinglePlayer}
                          disabled={!newPlayerDraft.trim()}
                          className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                        >
                          <UserPlus className="h-3.5 w-3.5 text-zinc-400" />
                          <span>{isEs ? "Añadir jugador" : "Add player"}</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setBulkPasteOpen((prev) => !prev)}
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
                      >
                        <ClipboardList className="h-3.5 w-3.5 text-zinc-400" />
                        <span>{isEs ? "Pegar lista" : "Paste list"}</span>
                      </button>

                      {excludedNamedCount > 0 && (
                        <button
                          type="button"
                          onClick={includeAllParticipants}
                          className="rounded-md px-2 py-1.5 text-[12px] font-medium text-zinc-300 transition-colors hover:text-white"
                        >
                          {isEs ? "Incluir todos" : "Include all"}
                        </button>
                      )}

                      {roster.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setRoster([])}
                          className="rounded-md px-2 py-1.5 text-[12px] text-zinc-500 transition-colors hover:text-zinc-200"
                        >
                          {isEs ? "Limpiar lista" : "Clear list"}
                        </button>
                      )}
                    </div>

                    {bulkPasteOpen && (
                      <div className="space-y-2 rounded-md border border-white/[0.08] bg-[#111113] p-3">
                        <textarea
                          value={bulkPasteText}
                          onChange={(e) => setBulkPasteText(e.target.value)}
                          rows={3}
                          placeholder={
                            isEs
                              ? "Un jugador por línea (o separados por coma)..."
                              : "One player per line (or comma-separated)..."
                          }
                          className="wl-input w-full resize-none rounded-md p-2.5 text-[12.5px]"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setBulkPasteOpen(false);
                              setBulkPasteText("");
                            }}
                            className="wl-btn-secondary rounded-md px-2.5 py-1 text-[12px]"
                          >
                            {isEs ? "Cancelar" : "Cancel"}
                          </button>
                          <button
                            type="button"
                            onClick={applyBulkPaste}
                            className="wl-btn-primary rounded-md px-3 py-1 text-[12px]"
                          >
                            {isEs ? "Añadir jugadores" : "Add players"}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Participant Rows with 1-Click Include/Exclude Toggle */}
                    {roster.length > 0 && (
                      <div className="max-h-[260px] space-y-2 overflow-y-auto pr-1">
                        {roster.map((row) => {
                          const isIncluded = row.role !== "excluded";
                          const hasPenalty =
                            isIncluded &&
                            row.penaltyKind !== "none" &&
                            row.penaltyValue > 0;
                          return (
                            <div
                              key={row.id}
                              className={`space-y-2 rounded-lg border px-3 py-2.5 transition-opacity ${
                                isIncluded
                                  ? "border-white/[0.07] bg-[#111113]"
                                  : "border-white/[0.04] bg-[#0B0B0E] opacity-60"
                              }`}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                {/* 1-click Incluido / Excluir toggle */}
                                <button
                                  type="button"
                                  role="checkbox"
                                  aria-checked={isIncluded}
                                  aria-label={
                                    isIncluded
                                      ? isEs
                                        ? `Excluir a ${row.name}`
                                        : `Exclude ${row.name}`
                                      : isEs
                                        ? `Incluir a ${row.name}`
                                        : `Include ${row.name}`
                                  }
                                  title={
                                    isIncluded
                                      ? isEs
                                        ? "Incluido en el reparto (clic para excluir)"
                                        : "Included in split (click to exclude)"
                                      : isEs
                                        ? "Excluido del reparto (clic para incluir)"
                                        : "Excluded from split (click to include)"
                                  }
                                  onClick={() =>
                                    toggleParticipantIncluded(row.id)
                                  }
                                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                                    isIncluded
                                      ? "border-[#52B788]/50 bg-[#52B788]/15 text-[#52B788]"
                                      : "border-white/[0.16] bg-[#09090B] text-transparent hover:border-white/[0.32]"
                                  }`}
                                >
                                  <Check className="h-3.5 w-3.5 stroke-[2.6]" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    toggleParticipantIncluded(row.id)
                                  }
                                  className={`min-w-[110px] flex-1 truncate text-left text-[13px] font-semibold transition-colors ${
                                    isIncluded
                                      ? "text-zinc-100"
                                      : "text-zinc-500 line-through"
                                  }`}
                                >
                                  {row.name}
                                </button>

                                {!isIncluded ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      toggleParticipantIncluded(row.id)
                                    }
                                    className="rounded border border-white/[0.08] bg-[#161619] px-2 py-0.5 text-[11px] font-medium text-zinc-400 transition-colors hover:border-white/[0.18] hover:text-zinc-100"
                                  >
                                    {isEs
                                      ? "Excluido · Incluir"
                                      : "Excluded · Include"}
                                  </button>
                                ) : (
                                  <>
                                    {/* Role Selector */}
                                    <select
                                      value={row.role}
                                      onChange={(e) =>
                                        updateParticipant(row.id, {
                                          role: e.target
                                            .value as SplitParticipantRole,
                                        })
                                      }
                                      aria-label={isEs ? "Rol" : "Role"}
                                      className="wl-input rounded-md px-2 py-1 text-[12px]"
                                    >
                                      <option value="member">
                                        {isEs ? "Miembro" : "Member"}
                                      </option>
                                      <option value="caller">Caller</option>
                                      <option value="scout">Scout</option>
                                    </select>

                                    {/* Penalty Quick Selector */}
                                    <div className="flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5 text-[11px]">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateParticipant(row.id, {
                                            penaltyKind: "none",
                                            penaltyValue: 0,
                                            penaltyReason: "",
                                          })
                                        }
                                        className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                                          row.penaltyKind === "none"
                                            ? "bg-zinc-200 text-zinc-950"
                                            : "text-zinc-500 hover:text-zinc-200"
                                        }`}
                                      >
                                        0
                                      </button>
                                      {PENALTY_PCT_PRESETS.map((pct) => {
                                        const active =
                                          row.penaltyKind === "percent" &&
                                          row.penaltyValue === pct;
                                        return (
                                          <button
                                            key={pct}
                                            type="button"
                                            onClick={() =>
                                              updateParticipant(row.id, {
                                                penaltyKind: "percent",
                                                penaltyValue: pct,
                                              })
                                            }
                                            className={`tabular-nums rounded px-1.5 py-0.5 font-semibold transition-colors ${
                                              active
                                                ? "bg-[#D9535F]/20 text-[#D9535F]"
                                                : "text-zinc-400 hover:text-zinc-100"
                                            }`}
                                          >
                                            -{pct}%
                                          </button>
                                        );
                                      })}
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateParticipant(row.id, {
                                            penaltyKind: "fixed",
                                            penaltyValue:
                                              row.penaltyKind === "fixed"
                                                ? row.penaltyValue
                                                : 100_000,
                                          })
                                        }
                                        className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                                          row.penaltyKind === "fixed"
                                            ? "bg-[#D9535F]/20 text-[#D9535F]"
                                            : "text-zinc-400 hover:text-zinc-100"
                                        }`}
                                      >
                                        {isEs ? "Fijo" : "Fixed"}
                                      </button>
                                    </div>
                                  </>
                                )}

                                <button
                                  type="button"
                                  onClick={() => removeParticipant(row.id)}
                                  aria-label={
                                    isEs ? "Quitar jugador" : "Remove player"
                                  }
                                  className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              {/* Optional Fixed Silver Amount + Motive Input */}
                              {isIncluded &&
                                (row.penaltyKind === "fixed" || hasPenalty) && (
                                  <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.05] pt-2">
                                    {row.penaltyKind === "fixed" && (
                                      <div className="w-36 shrink-0">
                                        <SilverInput
                                          value={row.penaltyValue}
                                          onChange={(val) =>
                                            updateParticipant(row.id, {
                                              penaltyValue: val,
                                            })
                                          }
                                          language={language}
                                          ariaLabel={
                                            isEs
                                              ? "Multa fija en plata"
                                              : "Fixed fine in silver"
                                          }
                                          className="wl-input tabular-nums w-full rounded-md px-2.5 py-1 text-right text-[12px] font-semibold text-[#D9535F]"
                                        />
                                      </div>
                                    )}
                                    <input
                                      value={row.penaltyReason}
                                      onChange={(e) =>
                                        updateParticipant(row.id, {
                                          penaltyReason: e.target.value,
                                        })
                                      }
                                      placeholder={
                                        isEs
                                          ? "Motivo (ej. Troleo, Muerte evitable, Llegó tarde)"
                                          : "Reason (e.g. Trolling, Avoidable death, Late)"
                                      }
                                      className="wl-input min-w-[180px] flex-1 rounded-md px-2.5 py-1 text-[12px]"
                                    />
                                  </div>
                                )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Penalty Silver Destination Toggle */}
                    {hasAnyPenalties && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
                        <span className="text-[12px] font-medium text-zinc-300">
                          {isEs ? "Plata de multas:" : "Penalized silver:"}
                        </span>
                        <div className="inline-flex rounded-md border border-white/[0.08] bg-[#09090B] p-0.5 text-[11.5px]">
                          <button
                            type="button"
                            onClick={() => setFineDestination("redistribute")}
                            className={`rounded px-2.5 py-1 font-semibold transition-colors ${
                              fineDestination === "redistribute"
                                ? "bg-zinc-100 text-zinc-950"
                                : "text-zinc-400 hover:text-zinc-100"
                            }`}
                          >
                            {isEs
                              ? "Redistribuir entre el resto"
                              : "Redistribute to party"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setFineDestination("guild_bank")}
                            className={`rounded px-2.5 py-1 font-semibold transition-colors ${
                              fineDestination === "guild_bank"
                                ? "bg-zinc-100 text-zinc-950"
                                : "text-zinc-400 hover:text-zinc-100"
                            }`}
                          >
                            {isEs
                              ? "Enviar al banco del gremio"
                              : "Send to guild bank"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{isEs ? "Atrás" : "Back"}</span>
                </button>
                <button
                  type="button"
                  disabled={
                    !effectiveTotalParticipants || includedNamedCount > 200
                  }
                  onClick={() => {
                    setPeopleCount((n) =>
                      Math.min(200, Math.max(minParticipants, n || 1)),
                    );
                    setStep(3);
                  }}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <span>{isEs ? "Siguiente" : "Next"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {(step === 3 || step === 4) && (
            <div className="space-y-4" key={role}>
              <h3 className="text-[17px] font-semibold tracking-tight text-zinc-50">
                {isEs ? "Bono de " : "Bonus · "}
                {participantRoleLabel(role, language)}
              </h3>
              {marked.length ? (
                <fieldset
                  disabled={calculating}
                  className="space-y-3 text-[13px]"
                >
                  <p>{marked.map((p) => p.name).join(", ")}</p>
                  <select
                    className="wl-input w-full rounded-md px-3 py-2"
                    value={bonus.kind}
                    aria-label={isEs ? "Tipo de bono" : "Bonus type"}
                    onChange={(e) =>
                      setBonus(
                        e.target.value === "fixed"
                          ? { kind: "fixed", amount_silver: 0 }
                          : { kind: "percent", bps: 0 },
                      )
                    }
                  >
                    <option value="percent">
                      {isEs
                        ? "Porcentaje total del neto"
                        : "Total percentage of net"}
                    </option>
                    <option value="fixed">
                      {isEs ? "Pago fijo c/u" : "Fixed pay each"}
                    </option>
                  </select>
                  {bonus.kind === "percent" ? (
                    <NumericDraftInput
                      value={bonus.bps / 100}
                      min={0}
                      max={100}
                      allowDecimal
                      ariaLabel={isEs ? "Porcentaje total" : "Total percentage"}
                      onChange={(pct) =>
                        setBonus({
                          kind: "percent",
                          bps: Math.round(pct * 100),
                        })
                      }
                      className="wl-input w-full rounded-md px-3 py-2 tabular-nums"
                    />
                  ) : (
                    <SilverInput
                      language={language}
                      value={bonus.amount_silver}
                      suffixLabel={silverUnit}
                      ariaLabel={isEs ? "Pago fijo c/u" : "Fixed pay each"}
                      onChange={(amount_silver) =>
                        setBonus({ kind: "fixed", amount_silver })
                      }
                      className="wl-input w-full rounded-md px-3 py-2 tabular-nums"
                    />
                  )}
                  <p className="text-zinc-400">
                    {isEs
                      ? "El bono se suma al pago base. Los porcentajes se calculan sobre el neto tras reparaciones e impuesto y se dividen entre los jugadores del rol."
                      : "Bonuses are added to base pay. Percentages use the net after repairs and tax and are shared among players in this role."}
                  </p>
                </fieldset>
              ) : (
                <p className="text-[13px] text-zinc-400">
                  {isEs
                    ? "Sin jugadores marcados. Puedes asignar el rol en el paso 2."
                    : "No players marked. Assign this role in step 2."}
                </p>
              )}
              {splitError && (
                <p role="alert" className="text-[13px] text-[#D9535F]">
                  {splitError}
                </p>
              )}
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={calculating}
                  onClick={() => {
                    setSplitError("");
                    setStep(step === 3 ? 2 : 3);
                  }}
                  className="wl-btn-secondary rounded-lg px-4 py-2 text-[13px]"
                >
                  {isEs ? "Atrás" : "Back"}
                </button>
                <button
                  type="button"
                  disabled={calculating}
                  onClick={() => (step === 3 ? setStep(4) : void showReceipt())}
                  className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
                >
                  {step === 3
                    ? isEs
                      ? "Siguiente"
                      : "Next"
                    : isEs
                      ? "Ver comprobante"
                      : "View receipt"}
                </button>
              </div>
            </div>
          )}

          {/* STEP 5: Executive Guild Settlement Sheet */}
          {step === 5 && cardData && (
            <div className="space-y-4">
              <SplitSummaryCard data={cardData} language={language} />

              <div className="space-y-3 border-t border-white/[0.08] pt-3.5">
                <ReceiptExportActions
                  data={cardData}
                  language={language}
                  disabled={saving}
                  onNotify={onNotify}
                  onBeforeExport={persistSplitOnce}
                />

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{isEs ? "Editar reparto" : "Edit split"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDone()}
                    className="wl-btn-secondary rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-zinc-100"
                  >
                    {isEs ? "Guardar y cerrar" : "Save & close"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
