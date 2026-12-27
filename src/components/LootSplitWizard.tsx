import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Coins,
  Copy,
  Download,
  Eye,
  Image as ImageIcon,
  Minus,
  Percent,
  Plus,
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
  TEXT,
} from "../lib/i18n";
import {
  copyReceiptImage,
  downloadReceiptPng,
  formatReceiptDiscordText,
  type ReceiptMissingPlayer,
  type SplitReceiptData,
} from "../lib/splitReceipt";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  ActivityProfile,
  Language,
  PingSplitRecord,
  SavePingSplitPayload,
} from "../types/pandora";

export type MissingPlayerAlert = ReceiptMissingPlayer;
export type SplitCardData = SplitReceiptData;

export function parseMissingPlayersJson(raw: string): MissingPlayerAlert[] {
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
  return {
    title: record.title,
    activity: record.activity_type,
    utcStamp: record.utc_stamp,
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
    missingPlayers: parseMissingPlayersJson(record.missing_players_json),
  };
}

/**
 * Controlled numeric input with a local string draft while focused so users can freely
 * clear the field and type any digit (e.g. 4-9) or decimal without snapping back to min.
 * Strictly parses and clamps on blur.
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

export function SplitSummaryCard({
  data,
  language,
}: {
  data: SplitCardData;
  language: Language;
}) {
  const isEs = language === "es";
  const displayTitle =
    data.title.trim() || activityLabel(data.activity, language);
  const partyDisplay =
    data.partyCap !== null ? `${data.players}/${data.partyCap}` : `${data.players}`;

  return (
    <div className="relative overflow-hidden rounded-xl border border-white/[0.1] bg-[#111113] p-5 shadow-[0_16px_44px_rgba(0,0,0,0.55)]">
      {/* Receipt Header */}
      <div className="relative flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold tracking-wider text-zinc-400 uppercase">
            {isEs ? "Comprobante de reparto" : "Loot split receipt"}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="rounded border border-white/[0.1] bg-[#161619] px-2 py-0.5 text-[11px] font-semibold text-zinc-200">
              {activityLabel(data.activity, language)}
            </span>
            <span className="tabular-nums text-[12px] font-medium text-zinc-400">
              {data.utcStamp}
            </span>
          </div>
          <h4 className="mt-1.5 truncate text-[17px] font-bold tracking-tight text-white">
            {displayTitle}
          </h4>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <PandoraShieldMark size={26} />
          <span className="text-[12px] font-semibold tracking-tight text-zinc-300">
            Pandora
          </span>
        </div>
      </div>

      {/* Prominent Payout per Person Block */}
      <div className="my-4 rounded-lg border border-white/[0.08] bg-[#161619] px-4 py-4 text-center">
        <div className="text-[12px] font-medium text-zinc-400">
          {isEs ? "Pago por persona" : "Payout per person"}
        </div>
        <div className="tabular-nums mt-1 text-[36px] font-bold leading-none tracking-tight text-amber-300 sm:text-[40px]">
          {formatSilver(data.perPerson, language)}
        </div>
        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-white/[0.09] bg-[#0D0D10] px-3 py-1 text-[12px] font-medium text-zinc-200">
          <Users className="h-3.5 w-3.5 text-zinc-400" />
          <span className="tabular-nums">
            {partyDisplay}{" "}
            {data.players === 1
              ? isEs
                ? "persona"
                : "person"
              : isEs
                ? "personas"
                : "people"}
          </span>
        </div>
      </div>

      {/* Ledger Breakdown Rows */}
      <div className="divide-y divide-white/[0.07] border-t border-white/[0.08] text-[13px]">
        <div className="flex items-center justify-between gap-3 py-2.5">
          <span className="text-zinc-400">
            {isEs ? "Valor bruto del cofre" : "Gross chest value"}
          </span>
          <span className="tabular-nums font-semibold text-zinc-100">
            {formatSilver(data.gross, language)}{" "}
            <span className="text-[11.5px] font-normal text-zinc-500">
              silver
            </span>
          </span>
        </div>

        {data.repair > 0 && (
          <>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-zinc-400">
                {isEs ? "Reparaciones / deducciones" : "Repairs / deductions"}
              </span>
              <span className="tabular-nums font-semibold text-rose-300">
                -{formatSilver(data.repair, language)}{" "}
                <span className="text-[11.5px] font-normal text-rose-300/70">
                  silver
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-zinc-400">
                {isEs ? "Cofre neto" : "Net chest"}
              </span>
              <span className="tabular-nums font-semibold text-zinc-100">
                {formatSilver(data.netAfterRepair, language)}{" "}
                <span className="text-[11.5px] font-normal text-zinc-500">
                  silver
                </span>
              </span>
            </div>
          </>
        )}

        {data.callerSilver > 0 && (
          <div className="flex items-center justify-between gap-3 py-2.5">
            <span className="text-zinc-400">Caller ({data.callerPct}%)</span>
            <span className="tabular-nums font-semibold text-amber-300">
              -{formatSilver(data.callerSilver, language)}{" "}
              <span className="text-[11.5px] font-normal text-zinc-500">
                silver
              </span>
            </span>
          </div>
        )}

        {data.activeScouts > 0 && data.scoutsTotalSilver > 0 && (
          <div className="flex items-center justify-between gap-3 py-2.5">
            <span className="text-zinc-400">
              Scouts ({data.activeScouts}){" "}
              <span className="tabular-nums text-[12px] text-zinc-500">
                · {formatSilver(data.perScoutSilver, language)}{" "}
                {isEs ? "c/u" : "ea"}
              </span>
            </span>
            <span className="tabular-nums font-semibold text-amber-300">
              -{formatSilver(data.scoutsTotalSilver, language)}{" "}
              <span className="text-[11.5px] font-normal text-zinc-500">
                silver
              </span>
            </span>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-2.5">
          <div>
            <span className="font-semibold text-zinc-100">
              {isEs ? "Plata neta a repartir" : "Net distributable silver"}
            </span>
            <span className="tabular-nums ml-2 text-[11.5px] text-zinc-500">
              ({data.players} × {formatSilver(data.perPerson, language)})
            </span>
          </div>
          <span className="tabular-nums font-bold text-[#34D399]">
            {formatSilver(data.distributable, language)}{" "}
            <span className="text-[11.5px] font-normal text-emerald-300/70">
              silver
            </span>
          </span>
        </div>
      </div>

      {/* Missing Items Warning inside receipt when applicable */}
      {data.missingPlayers.length > 0 && (
        <div className="relative mt-3.5 flex items-start gap-2.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-[12px] text-[#FCA5A5]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F87171]" />
          <div className="min-w-0 leading-snug">
            <span className="font-semibold text-[#F87171]">
              {isEs ? "Faltan objetos por devolver:" : "Pending item returns:"}{" "}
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
          <Check className="h-3.5 w-3.5 text-emerald-400" />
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
          <Check className="h-3.5 w-3.5 text-emerald-400" />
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
        <span>
          {isEs ? "Copiar texto para Discord" : "Copy Discord text"}
        </span>
      </button>
    </div>
  );
}

interface LootSplitWizardProps {
  open: boolean;
  language: Language;
  contentTitle: string;
  activity: ActivityProfile;
  initialChestSilver: number;
  initialParticipants: number;
  defaultScoutFixedPay: number;
  missingPlayers: MissingPlayerAlert[];
  onClose: () => void;
  onNotify: (msg: string) => void;
  onSplitSaved?: (record: PingSplitRecord) => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5;
type ScoutPayKind = "fixed" | "percent";

function formatUtcStamp(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} · ${hh}:${min} UTC`;
}

function createSplitId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ping-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function LootSplitWizard({
  open,
  language,
  contentTitle,
  activity,
  initialChestSilver,
  initialParticipants,
  defaultScoutFixedPay,
  missingPlayers,
  onClose,
  onNotify,
  onSplitSaved,
}: LootSplitWizardProps) {
  const t = TEXT[language];
  const isEs = language === "es";
  const partyCap = ACTIVITY_PARTY_CAP[activity];

  const [recordId] = useState<string>(() => createSplitId());
  const [step, setStep] = useState<WizardStep>(1);
  const [chestSilver, setChestSilver] = useState<number>(
    Math.max(0, Math.trunc(initialChestSilver)),
  );
  const [bankRepair, setBankRepair] = useState<number>(0);
  const [showRepairInput, setShowRepairInput] = useState(false);

  const [peopleCount, setPeopleCount] = useState<number>(
    Math.max(1, initialParticipants || partyCap || 10),
  );

  const [callerPct, setCallerPct] = useState<number>(0);
  const [callerManualMode, setCallerManualMode] = useState(false);

  const [hasScouts, setHasScouts] = useState<boolean>(false);
  const [scoutCount, setScoutCount] = useState<number>(1);
  const [scoutPayKind, setScoutPayKind] = useState<ScoutPayKind>("fixed");
  const [scoutFixedPerScout, setScoutFixedPerScout] = useState<number>(
    Math.max(0, Math.trunc(defaultScoutFixedPay || 1_500_000)),
  );
  const [scoutTotalPct, setScoutTotalPct] = useState<number>(10);

  const [utcStamp] = useState<string>(() => formatUtcStamp(new Date()));
  const [saving, setSaving] = useState(false);

  const savedSignatureRef = useRef<string | null>(null);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);

  const summary = useMemo(() => {
    const gross = Math.max(0, Math.trunc(chestSilver || 0));
    const repair = Math.min(gross, Math.max(0, Math.trunc(bankRepair || 0)));
    const netAfterRepair = Math.max(0, gross - repair);

    const safeCallerPct = Math.min(50, Math.max(0, Number(callerPct) || 0));
    const callerBps = Math.round(safeCallerPct * 100);
    const callerSilver = Math.floor((netAfterRepair * callerBps) / 10_000);
    const afterCaller = Math.max(0, netAfterRepair - callerSilver);

    const activeScouts = hasScouts
      ? Math.min(20, Math.max(1, Math.trunc(scoutCount || 1)))
      : 0;
    let scoutsTotalSilver = 0;
    let perScoutSilver = 0;

    if (activeScouts > 0) {
      if (scoutPayKind === "fixed") {
        const rawTotal =
          Math.max(0, Math.trunc(scoutFixedPerScout || 0)) * activeScouts;
        scoutsTotalSilver = Math.min(afterCaller, rawTotal);
        perScoutSilver = Math.floor(scoutsTotalSilver / activeScouts);
      } else {
        const safeScoutPct = Math.min(
          50,
          Math.max(0, Number(scoutTotalPct) || 0),
        );
        const scoutBps = Math.round(safeScoutPct * 100);
        scoutsTotalSilver = Math.min(
          afterCaller,
          Math.floor((afterCaller * scoutBps) / 10_000),
        );
        perScoutSilver = Math.floor(scoutsTotalSilver / activeScouts);
      }
    }

    const distributable = Math.max(0, afterCaller - scoutsTotalSilver);
    const players = Math.min(200, Math.max(1, Math.trunc(peopleCount || 1)));
    const perPerson = Math.floor(distributable / players);

    return {
      gross,
      repair,
      netAfterRepair,
      callerPct: safeCallerPct,
      callerSilver,
      activeScouts,
      scoutsTotalSilver,
      perScoutSilver,
      distributable,
      players,
      perPerson,
    };
  }, [
    chestSilver,
    bankRepair,
    callerPct,
    hasScouts,
    scoutCount,
    scoutPayKind,
    scoutFixedPerScout,
    scoutTotalPct,
    peopleCount,
  ]);

  if (!open) return null;

  const cardData: SplitCardData = {
    title: contentTitle.trim() || activityLabel(activity, language),
    activity,
    utcStamp,
    gross: summary.gross,
    repair: summary.repair,
    netAfterRepair: summary.netAfterRepair,
    players: summary.players,
    partyCap,
    callerPct: summary.callerPct,
    callerSilver: summary.callerSilver,
    activeScouts: summary.activeScouts,
    scoutsTotalSilver: summary.scoutsTotalSilver,
    perScoutSilver: summary.perScoutSilver,
    distributable: summary.distributable,
    perPerson: summary.perPerson,
    missingPlayers,
  };

  function buildSavePayload(discordMarkdown: string): SavePingSplitPayload {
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
      missing_players_json: JSON.stringify(missingPlayers),
      discord_markdown: discordMarkdown,
    };
  }

  async function persistSplitOnce(): Promise<void> {
    if (summary.gross <= 0) return;

    const discordMarkdown = formatReceiptDiscordText(cardData, language);
    const payload = buildSavePayload(discordMarkdown);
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
        savedSignatureRef.current = signature;
        onSplitSaved?.({
          id: recordId,
          title: payload.title,
          activity_type: payload.activity_type,
          utc_stamp: payload.utc_stamp,
          gross_silver: payload.gross_silver,
          bank_repair_silver: payload.bank_repair_silver,
          net_chest_silver: payload.net_chest_silver,
          participants_count: payload.participants_count,
          party_cap: payload.party_cap,
          caller_pct: payload.caller_pct,
          caller_silver: payload.caller_silver,
          scout_count: payload.scout_count,
          scouts_total_silver: payload.scouts_total_silver,
          per_scout_silver: payload.per_scout_silver,
          distributable_silver: payload.distributable_silver,
          per_person_silver: payload.per_person_silver,
          missing_players_json: payload.missing_players_json,
          discord_markdown: payload.discord_markdown,
          created_at: new Date().toISOString(),
        });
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
    onClose();
  }

  const stepProgress = step === 5 ? 4 : step;
  const repairExceedsChest = chestSilver > 0 && bankRepair > chestSilver;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className={`wl-modal-surface wl-animate-card relative w-full overflow-hidden rounded-xl ${
          step === 5 ? "max-w-[600px]" : "max-w-[540px]"
        }`}
      >
        {/* Top Bar */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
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
          <div className="grid grid-cols-4 gap-1 px-5 pt-3">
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

        {/* Step Body */}
        <div className="p-5 sm:p-6">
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
                  suffixLabel="silver"
                  suffixClassName="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-[12px] font-semibold text-zinc-300"
                  className="wl-input tabular-nums w-full rounded-lg py-3 pr-20 pl-4 text-[22px] font-bold text-amber-300"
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
                      suffixLabel="silver"
                      className="wl-input tabular-nums w-full rounded-lg py-2 pr-16 pl-3.5 text-[15px] font-bold text-zinc-50"
                      ariaLabel={isEs ? "Reparación del banco" : "Bank repair"}
                    />

                    {repairExceedsChest && (
                      <p className="text-[12px] text-rose-300">
                        {isEs
                          ? "La reparación supera el cofre; el cofre neto quedará en 0."
                          : "Repair exceeds the chest value; net chest will be 0."}
                      </p>
                    )}
                  </div>
                )}
              </div>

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

          {/* STEP 2: How many people? */}
          {step === 2 && (
            <div className="space-y-4">
              <h3 className="text-[17px] font-semibold tracking-tight text-zinc-50">
                {isEs
                  ? "¿Cuántas personas son?"
                  : "How many people are splitting?"}
              </h3>

              <div className="flex items-center justify-center gap-4 py-2">
                <button
                  type="button"
                  onClick={() => setPeopleCount((n) => Math.max(1, n - 1))}
                  className="wl-btn-secondary flex h-11 w-11 items-center justify-center rounded-lg"
                >
                  <Minus className="h-5 w-5" />
                </button>
                <div className="flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#0D0D10] px-5 py-2">
                  <Users className="h-5 w-5 text-zinc-400" />
                  <NumericDraftInput
                    value={peopleCount}
                    onChange={setPeopleCount}
                    min={1}
                    max={200}
                    ariaLabel={
                      isEs ? "Número de personas" : "Number of participants"
                    }
                    className="tabular-nums w-16 bg-transparent text-center text-[26px] font-bold text-zinc-50 outline-none"
                  />
                  {partyCap !== null && (
                    <span className="tabular-nums text-[15px] font-semibold text-zinc-400">
                      / {partyCap}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPeopleCount((n) => Math.min(200, n + 1))}
                  className="wl-btn-secondary flex h-11 w-11 items-center justify-center rounded-lg"
                >
                  <Plus className="h-5 w-5" />
                </button>
              </div>

              {partyCap !== null && (
                <div className="text-center text-[12px] text-zinc-300">
                  {peopleCount > partyCap ? (
                    <span className="text-rose-300">
                      {isEs
                        ? `Supera la capacidad estándar de ${activityLabel(activity, language)} (${partyCap}).`
                        : `Exceeds standard ${activityLabel(activity, language)} cap (${partyCap}).`}
                    </span>
                  ) : (
                    <span>
                      {isEs
                        ? `Capacidad estándar de ${activityLabel(activity, language)}: ${partyCap}`
                        : `Standard ${activityLabel(activity, language)} cap: ${partyCap}`}
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap justify-center gap-2">
                {[4, 5, 7, 10, 15, 20].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setPeopleCount(preset)}
                    className={`tabular-nums rounded-lg border px-3.5 py-1.5 text-[13px] font-semibold transition-all ${
                      peopleCount === preset
                        ? "border-white/30 bg-zinc-50 text-[#08080A]"
                        : "border-white/[0.1] bg-[#16161C] text-zinc-200 hover:text-zinc-50"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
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
                  onClick={() => {
                    setPeopleCount((n) => Math.min(200, Math.max(1, n || 1)));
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

          {/* STEP 3: Caller / Organizer Cut % */}
          {step === 3 && (
            <div className="space-y-4">
              <h3 className="text-[17px] font-semibold tracking-tight text-zinc-50">
                {isEs
                  ? "¿Qué % te quedas tú / caller?"
                  : "What % do you / the caller keep?"}
              </h3>

              <div className="grid grid-cols-4 gap-2">
                {[0, 5, 10].map((pct) => {
                  const selected = !callerManualMode && callerPct === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => {
                        setCallerManualMode(false);
                        setCallerPct(pct);
                      }}
                      className={`tabular-nums rounded-lg border py-3 text-[15px] font-bold transition-all active:scale-[0.97] ${
                        selected
                          ? "border-white/25 bg-zinc-100 text-zinc-950 shadow-md"
                          : "border-white/[0.08] bg-[#161619] text-zinc-200 hover:border-white/[0.18]"
                      }`}
                    >
                      {pct}%
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCallerManualMode(true)}
                  className={`rounded-lg border py-3 text-[13px] font-semibold transition-all active:scale-[0.97] ${
                    callerManualMode
                      ? "border-white/25 bg-zinc-100 text-zinc-950 shadow-md"
                      : "border-white/[0.08] bg-[#161619] text-zinc-200 hover:border-white/[0.18] hover:text-white"
                  }`}
                >
                  {isEs ? "Manual" : "Custom"}
                </button>
              </div>

              {callerManualMode && (
                <div className="relative">
                  <NumericDraftInput
                    value={callerPct}
                    onChange={setCallerPct}
                    min={0}
                    max={50}
                    allowDecimal
                    autoFocus
                    ariaLabel={
                      isEs ? "Porcentaje del caller" : "Caller percentage"
                    }
                    className="wl-input tabular-nums w-full rounded-lg py-2.5 pr-10 pl-4 text-[17px] font-bold text-zinc-50"
                  />
                  <Percent className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-zinc-300" />
                </div>
              )}

              <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0D0D10] px-4 py-2.5 text-[13px]">
                <span className="text-zinc-300">
                  {isEs ? "Parte para caller" : "Caller share"}
                </span>
                <span className="tabular-nums font-semibold text-amber-300">
                  {formatSilver(summary.callerSilver, language)} silver
                </span>
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{isEs ? "Atrás" : "Back"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCallerPct((p) => Math.min(50, Math.max(0, p || 0)));
                    setStep(4);
                  }}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                >
                  <span>{isEs ? "Siguiente" : "Next"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: Scouts? */}
          {step === 4 && (
            <div className="space-y-4">
              <h3 className="text-[17px] font-semibold tracking-tight text-zinc-50">
                {isEs ? "¿Hubo scouts?" : "Were there any scouts?"}
              </h3>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setHasScouts(false);
                    setStep(5);
                  }}
                  className={`rounded-lg border px-4 py-3.5 text-center transition-all active:scale-[0.98] ${
                    !hasScouts
                      ? "border-white/[0.18] bg-[#17171D] text-zinc-50 hover:bg-white/[0.1]"
                      : "border-white/[0.1] bg-[#111116] text-zinc-300 hover:text-zinc-50"
                  }`}
                >
                  <div className="text-[15px] font-bold">No</div>
                  <div className="mt-0.5 text-[12px] text-zinc-300">
                    {isEs ? "Ir al comprobante" : "Go to receipt"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setHasScouts(true)}
                  className={`rounded-lg border px-4 py-3.5 text-center transition-all active:scale-[0.98] ${
                    hasScouts
                      ? "border-white/25 bg-white/[0.1] text-white"
                      : "border-white/[0.08] bg-[#0D0D10] text-zinc-300 hover:border-white/[0.16] hover:text-white"
                  }`}
                >
                  <div className="flex items-center justify-center gap-1.5 text-[15px] font-bold">
                    <Eye className="h-4 w-4 text-zinc-300" />
                    <span>{isEs ? "Sí" : "Yes"}</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-zinc-400">
                    {isEs ? "Indicar pago" : "Set payout"}
                  </div>
                </button>
              </div>

              {hasScouts && (
                <div className="wl-animate-fade space-y-3.5 rounded-lg border border-white/[0.1] bg-[#111116]/88 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-zinc-100">
                      {isEs ? "¿Cuántos scouts?" : "How many scouts?"}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {[1, 2, 3].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setScoutCount(n)}
                          className={`tabular-nums h-8 w-9 rounded-md text-[13px] font-semibold transition-colors ${
                            scoutCount === n
                              ? "bg-zinc-50 text-[#08080A]"
                              : "border border-white/[0.1] bg-[#17171D] text-zinc-200 hover:text-zinc-50"
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                      <NumericDraftInput
                        value={scoutCount}
                        onChange={setScoutCount}
                        min={1}
                        max={20}
                        ariaLabel={isEs ? "Cantidad de scouts" : "Scout count"}
                        className="wl-input tabular-nums h-8 w-14 rounded-md px-2 text-center text-[13px] font-semibold"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/[0.1] bg-[#08080C] p-1">
                    <button
                      type="button"
                      onClick={() => setScoutPayKind("fixed")}
                      className={`rounded-md py-1.5 text-[12.5px] font-semibold transition-colors ${
                        scoutPayKind === "fixed"
                          ? "bg-zinc-50 text-[#08080A]"
                          : "text-zinc-300 hover:text-zinc-50"
                      }`}
                    >
                      {isEs ? "Pago fijo c/u" : "Fixed each"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setScoutPayKind("percent")}
                      className={`rounded-md py-1.5 text-[12.5px] font-semibold transition-colors ${
                        scoutPayKind === "percent"
                          ? "bg-zinc-50 text-[#08080A]"
                          : "text-zinc-300 hover:text-zinc-50"
                      }`}
                    >
                      {isEs ? "Porcentaje total" : "Total %"}
                    </button>
                  </div>

                  {scoutPayKind === "fixed" ? (
                    <SilverInput
                      value={scoutFixedPerScout}
                      onChange={setScoutFixedPerScout}
                      language={language}
                      suffixLabel="silver"
                      className="wl-input tabular-nums w-full rounded-lg py-2 pr-16 pl-3.5 text-[15px] font-bold text-amber-300"
                      ariaLabel={
                        isEs ? "Pago fijo por scout" : "Fixed pay per scout"
                      }
                    />
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-4 gap-1.5">
                        {[5, 10, 15].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setScoutTotalPct(pct)}
                            className={`tabular-nums rounded-md border py-2 text-[13px] font-semibold ${
                              scoutTotalPct === pct
                                ? "border-white/25 bg-zinc-100 text-zinc-950"
                                : "border-white/[0.08] bg-[#161619] text-zinc-200 hover:text-white"
                            }`}
                          >
                            {pct}%
                          </button>
                        ))}
                        <NumericDraftInput
                          value={scoutTotalPct}
                          onChange={setScoutTotalPct}
                          min={0}
                          max={50}
                          allowDecimal
                          ariaLabel={
                            isEs ? "Porcentaje total scouts" : "Total scout %"
                          }
                          className="wl-input tabular-nums rounded-md px-2 py-2 text-center text-[13px] font-semibold"
                        />
                      </div>
                      <div className="tabular-nums flex items-center justify-between text-[12px] text-zinc-300">
                        <span>
                          {isEs ? "Cada scout recibe" : "Each scout gets"}
                        </span>
                        <span className="font-semibold text-amber-300">
                          {formatSilver(summary.perScoutSilver, language)} silver
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{isEs ? "Atrás" : "Back"}</span>
                </button>
                {hasScouts && (
                  <button
                    type="button"
                    onClick={() => {
                      setScoutCount((n) => Math.min(20, Math.max(1, n || 1)));
                      setScoutTotalPct((p) => Math.min(50, Math.max(0, p || 0)));
                      setStep(5);
                    }}
                    className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px]"
                  >
                    <span>
                      {isEs ? "Ver comprobante" : "View receipt"}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* STEP 5: Official Transparency Receipt (Comprobante de reparto) */}
          {step === 5 && (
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
                    onClick={() => setStep(1)}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{isEs ? "Editar" : "Edit"}</span>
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
