import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Coins,
  Copy,
  Eye,
  Minus,
  Percent,
  Plus,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { PandoraShieldMark } from "./Sidebar";
import { SilverInput } from "./SilverInput";
import {
  ACTIVITY_PARTY_CAP,
  activityLabel,
  formatCompactSilver,
  formatSilver,
  formatSplitDiscordHeader,
  TEXT,
} from "../lib/i18n";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  ActivityProfile,
  Language,
  PingSplitRecord,
  SavePingSplitPayload,
} from "../types/pandora";

export interface MissingPlayerAlert {
  playerName: string;
  missingCount: number;
  missingSilver: number;
}

export interface SplitCardData {
  title: string;
  activity: ActivityProfile;
  utcStamp: string;
  gross: number;
  repair: number;
  netAfterRepair: number;
  players: number;
  partyCap: number | null;
  callerPct: number;
  callerSilver: number;
  activeScouts: number;
  scoutsTotalSilver: number;
  perScoutSilver: number;
  distributable: number;
  perPerson: number;
  missingPlayers: MissingPlayerAlert[];
}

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

export function SplitSummaryCard({
  data,
  language,
}: {
  data: SplitCardData;
  language: Language;
}) {
  const isEs = language === "es";
  const displayTitle = data.title.trim() || activityLabel(data.activity, language);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#E2B866]/30 bg-gradient-to-b from-[#121216] via-[#0B0B0E] to-[#08080A] p-5 shadow-[0_16px_48px_rgba(0,0,0,0.6)]">
      {/* Warm gold top accent glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-28"
        style={{
          background:
            "radial-gradient(ellipse 80% 70% at 50% 0%, rgba(226, 184, 102, 0.16), transparent 72%)",
        }}
      />

      {/* Card Header */}
      <div className="relative flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md border border-[#E2B866]/30 bg-[#E2B866]/12 px-2 py-0.5 text-[11px] font-semibold text-[#E2B866]">
              {activityLabel(data.activity, language)}
            </span>
            <span className="tabular-nums text-[11.5px] font-medium text-[#98989F]">
              {data.utcStamp}
            </span>
          </div>
          <h4 className="mt-1.5 truncate text-[18px] font-bold tracking-tight text-[#FAFAFA]">
            {displayTitle}
          </h4>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <PandoraShieldMark size={30} />
          <span className="text-[12px] font-semibold tracking-tight text-[#98989F]">
            Pandora
          </span>
        </div>
      </div>

      {/* Hero Payout per Person */}
      <div className="relative py-5 text-center">
        <div className="text-[11.5px] font-semibold uppercase tracking-[0.14em] text-[#98989F]">
          {isEs ? "Pago por persona" : "Payout per person"}
        </div>
        <div className="tabular-nums mt-1.5 text-[38px] font-bold leading-none tracking-tight text-[#E2B866] sm:text-[42px]">
          {formatSilver(data.perPerson, language)}
        </div>
        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-white/[0.04] px-3 py-1 text-[12px] font-medium text-[#FAFAFA]">
          <Users className="h-3.5 w-3.5 text-[#E2B866]" />
          <span className="tabular-nums">
            {data.partyCap !== null
              ? `${data.players}/${data.partyCap}`
              : data.players}{" "}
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

      {/* Compact Breakdown Grid */}
      <div className="relative grid grid-cols-2 gap-2.5 border-t border-white/[0.08] pt-3.5">
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5">
          <div className="text-[11px] font-medium text-[#98989F]">
            {isEs ? "Cofre neto" : "Net chest"}
          </div>
          <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[#FAFAFA]">
            {formatSilver(data.netAfterRepair, language)}
          </div>
          {data.repair > 0 && (
            <div className="tabular-nums mt-0.5 text-[11px] text-[#8E8E93]">
              −{formatSilver(data.repair, language)}{" "}
              {isEs ? "reparación" : "repair"}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5">
          <div className="text-[11px] font-medium text-[#98989F]">
            {isEs ? "A repartir" : "Distributable"}
          </div>
          <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[#34D399]">
            {formatSilver(data.distributable, language)}
          </div>
          <div className="tabular-nums mt-0.5 text-[11px] text-[#8E8E93]">
            {data.players} × {formatSilver(data.perPerson, language)}
          </div>
        </div>

        {data.callerSilver > 0 && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[#98989F]">
              Caller ({data.callerPct}%)
            </div>
            <div className="tabular-nums mt-0.5 text-[14.5px] font-semibold text-[#E2B866]">
              {formatSilver(data.callerSilver, language)}
            </div>
          </div>
        )}

        {data.activeScouts > 0 && data.scoutsTotalSilver > 0 && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[#98989F]">
              Scouts ({data.activeScouts})
            </div>
            <div className="tabular-nums mt-0.5 text-[14.5px] font-semibold text-[#E2B866]">
              {formatSilver(data.perScoutSilver, language)}{" "}
              <span className="text-[11px] font-normal text-[#98989F]">
                {isEs ? "c/u" : "ea"}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Missing Items Warning inside card when applicable */}
      {data.missingPlayers.length > 0 && (
        <div className="relative mt-3.5 flex items-start gap-2.5 rounded-xl border border-[#F87171]/35 bg-[#F87171]/12 px-3.5 py-2.5 text-[12px] text-[#FCA5A5]">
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

const REPAIR_QUICK_ADDS = [
  { amount: 100_000, label: "+100K" },
  { amount: 250_000, label: "+250K" },
  { amount: 500_000, label: "+500K" },
  { amount: 1_000_000, label: "+1M" },
] as const;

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
  const [copied, setCopied] = useState(false);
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
      ? Math.max(1, Math.trunc(scoutCount || 1))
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
    const players = Math.max(1, Math.trunc(peopleCount || 1));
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

  function buildDiscordText(): string {
    const header = formatSplitDiscordHeader(contentTitle, activity, language);
    const lines: string[] = [];
    lines.push(header);
    lines.push(`🕒 ${utcStamp}`);
    lines.push("");
    const partyDisplay =
      partyCap !== null ? `${summary.players}/${partyCap}` : `${summary.players}`;
    lines.push(
      isEs
        ? `💰 **Pago por persona (${partyDisplay}):** **${formatSilver(summary.perPerson, language)} silver**`
        : `💰 **Payout per person (${partyDisplay}):** **${formatSilver(summary.perPerson, language)} silver**`,
    );
    lines.push(
      isEs
        ? `📦 Cofre neto: ${formatSilver(summary.netAfterRepair, language)} silver${summary.repair > 0 ? ` (tras −${formatSilver(summary.repair, language)} reparación)` : ""}`
        : `📦 Net chest: ${formatSilver(summary.netAfterRepair, language)} silver${summary.repair > 0 ? ` (after −${formatSilver(summary.repair, language)} repair)` : ""}`,
    );
    if (summary.callerSilver > 0) {
      lines.push(
        `🎙️ Caller (${summary.callerPct}%): ${formatSilver(summary.callerSilver, language)} silver`,
      );
    }
    if (summary.activeScouts > 0 && summary.scoutsTotalSilver > 0) {
      lines.push(
        isEs
          ? `👁️ Scouts (${summary.activeScouts}): ${formatSilver(summary.perScoutSilver, language)} c/u (${formatSilver(summary.scoutsTotalSilver, language)} total)`
          : `👁️ Scouts (${summary.activeScouts}): ${formatSilver(summary.perScoutSilver, language)} each (${formatSilver(summary.scoutsTotalSilver, language)} total)`,
      );
    }
    if (missingPlayers.length > 0) {
      const list = missingPlayers
        .map((m) => `${m.playerName} (${m.missingCount})`)
        .join(", ");
      lines.push("");
      lines.push(
        isEs
          ? `⚠️ Faltan por devolver: ${list}`
          : `⚠️ Missing returns: ${list}`,
      );
    }
    return lines.join("\n");
  }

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

    const discordMarkdown = buildDiscordText();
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
        // Fallback so browser preview outside Tauri still reflects the entry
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

  async function handleCopySummary() {
    const ok = await copyToClipboard(buildDiscordText());
    if (ok) {
      setCopied(true);
      onNotify(t.copied);
      setTimeout(() => setCopied(false), 1800);
    }
    await persistSplitOnce();
  }

  async function handleDone() {
    await persistSplitOnce();
    onClose();
  }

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

  const stepProgress = step === 5 ? 4 : step;
  const repairExceedsChest = chestSilver > 0 && bankRepair > chestSilver;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
    >
      <div className="wl-animate-card relative w-full max-w-[540px] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0B0B0E] shadow-[0_28px_90px_rgba(0,0,0,0.8)]">
        {/* Top Bar */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Coins className="h-4 w-4 text-[#E2B866]" />
            <span className="text-[14px] font-semibold text-[#FAFAFA]">
              {t.splitLootBtn}
            </span>
            {step < 5 && (
              <span className="tabular-nums rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#98989F]">
                {step}/4
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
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
                  idx <= stepProgress ? "bg-[#E2B866]" : "bg-white/[0.08]"
                }`}
              />
            ))}
          </div>
        )}

        {/* Step Body */}
        <div className="p-5 sm:p-6">
          {/* STEP 1: Chest Silver + Optional Bank Repair */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-[18px] font-semibold tracking-tight text-[#FAFAFA]">
                  {isEs
                    ? "¿Cuánto dinero hay en el cofre?"
                    : "How much silver is in the chest?"}
                </h3>
                <p className="mt-1 text-[13px] text-[#98989F]">
                  {isEs
                    ? "Escribe el valor total o ajusta el estimado del cofre."
                    : "Enter the total chest value or adjust the estimate."}
                </p>
              </div>

              <div className="space-y-3">
                <SilverInput
                  value={chestSilver}
                  onChange={setChestSilver}
                  language={language}
                  autoFocus
                  suffixLabel="silver"
                  suffixClassName="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-[12px] font-semibold uppercase tracking-wider text-[#98989F]"
                  className="wl-input tabular-nums w-full rounded-xl py-3.5 pr-20 pl-4 text-[24px] font-bold text-[#E2B866]"
                  ariaLabel={isEs ? "Plata en el cofre" : "Silver in chest"}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="tabular-nums text-[12.5px] font-medium text-[#98989F]">
                    {formatSilver(chestSilver, language)} silver
                    {chestSilver >= 1_000
                      ? ` · ${formatCompactSilver(chestSilver, language)}`
                      : ""}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {[1_000_000, 5_000_000, 10_000_000].map((delta) => (
                      <button
                        key={delta}
                        type="button"
                        onClick={() => setChestSilver((v) => v + delta)}
                        className="tabular-nums rounded-lg border border-white/[0.08] bg-[#17171A] px-2.5 py-1 text-[11.5px] font-semibold text-[#FAFAFA] transition-colors hover:border-white/[0.18]"
                      >
                        +{delta / 1_000_000}M
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Optional Bank Repair */}
              <div className="rounded-xl border border-white/[0.08] bg-[#111113]/80 p-3.5">
                {!showRepairInput && bankRepair === 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowRepairInput(true)}
                    className="flex w-full items-center justify-between text-left text-[13px] font-medium text-[#98989F] transition-colors hover:text-[#FAFAFA]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Wrench className="h-3.5 w-3.5" />
                      {isEs
                        ? "Añadir reparación del banco (opcional)"
                        : "Add bank repair cost (optional)"}
                    </span>
                    <Plus className="h-4 w-4" />
                  </button>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#FAFAFA]">
                        <Wrench className="h-3.5 w-3.5 text-[#E2B866]" />
                        {isEs ? "Reparación del banco" : "Bank repair"}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setBankRepair(0);
                          setShowRepairInput(false);
                        }}
                        className="text-[11.5px] text-[#8E8E93] transition-colors hover:text-[#FAFAFA]"
                      >
                        {isEs ? "Quitar" : "Clear"}
                      </button>
                    </div>

                    <SilverInput
                      value={bankRepair}
                      onChange={setBankRepair}
                      language={language}
                      suffixLabel="silver"
                      className="wl-input tabular-nums w-full rounded-lg py-2.5 pr-16 pl-3.5 text-[16px] font-bold text-[#FAFAFA]"
                      ariaLabel={isEs ? "Reparación del banco" : "Bank repair"}
                    />

                    {/* Live Readout + Quick-Add Pills */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="tabular-nums text-[12px] font-medium text-[#98989F]">
                        {formatSilver(bankRepair, language)} silver
                        {bankRepair >= 1_000
                          ? ` · ${formatCompactSilver(bankRepair, language)}`
                          : ""}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {REPAIR_QUICK_ADDS.map((pill) => (
                          <button
                            key={pill.amount}
                            type="button"
                            onClick={() =>
                              setBankRepair((v) => v + pill.amount)
                            }
                            className="tabular-nums rounded-md border border-white/[0.08] bg-[#17171A] px-2 py-1 text-[11px] font-semibold text-[#FAFAFA] transition-colors hover:border-white/[0.18]"
                          >
                            {pill.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Live Net Chest Summary Line */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0B0B0E]/85 px-3 py-2 text-[12px]">
                      <span className="font-medium text-[#98989F]">
                        {isEs ? "Cofre neto" : "Net chest"}
                      </span>
                      <span className="tabular-nums font-medium text-[#A1A1AA]">
                        {formatSilver(summary.gross, language)} −{" "}
                        {formatSilver(summary.repair, language)} ={" "}
                        <strong className="font-semibold text-[#E2B866]">
                          {formatSilver(summary.netAfterRepair, language)} silver
                        </strong>
                      </span>
                    </div>

                    {repairExceedsChest && (
                      <p className="text-[11.5px] text-amber-300/90">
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
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-[14px]"
                >
                  <span>{isEs ? "Siguiente" : "Next"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: How many people? */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-[18px] font-semibold tracking-tight text-[#FAFAFA]">
                  {isEs
                    ? "¿Cuántas personas son?"
                    : "How many people are splitting?"}
                </h3>
                <p className="mt-1 text-[13px] text-[#98989F]">
                  {isEs
                    ? "Jugadores que reciben parte igual del botín."
                    : "Players receiving an equal share of the loot."}
                </p>
              </div>

              <div className="flex items-center justify-center gap-4 py-2">
                <button
                  type="button"
                  onClick={() => setPeopleCount((n) => Math.max(1, n - 1))}
                  className="wl-btn-secondary flex h-12 w-12 items-center justify-center rounded-xl"
                >
                  <Minus className="h-5 w-5" />
                </button>
                <div className="flex items-center gap-2 rounded-xl border border-white/[0.12] bg-[#111113] px-5 py-2.5">
                  <Users className="h-5 w-5 text-[#E2B866]" />
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={peopleCount}
                    onChange={(e) =>
                      setPeopleCount(
                        Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                      )
                    }
                    className="no-spinners tabular-nums w-16 bg-transparent text-center text-[28px] font-bold text-[#FAFAFA] outline-none"
                  />
                  {partyCap !== null && (
                    <span className="tabular-nums text-[15px] font-semibold text-[#8E8E93]">
                      / {partyCap}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPeopleCount((n) => Math.min(200, n + 1))}
                  className="wl-btn-secondary flex h-12 w-12 items-center justify-center rounded-xl"
                >
                  <Plus className="h-5 w-5" />
                </button>
              </div>

              {partyCap !== null && (
                <div className="text-center text-[12px] text-[#98989F]">
                  {peopleCount > partyCap ? (
                    <span className="text-amber-300">
                      {isEs
                        ? `Supera la capacidad estándar de ${activityLabel(activity, language)} (${partyCap}).`
                        : `Exceeds standard ${activityLabel(activity, language)} cap (${partyCap}).`}
                    </span>
                  ) : (
                    <span>
                      {isEs
                        ? `Capacidad estándar de ${activityLabel(activity, language)}: ${partyCap} jugadores`
                        : `Standard ${activityLabel(activity, language)} party size: ${partyCap} players`}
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
                    className={`tabular-nums rounded-xl border px-3.5 py-1.5 text-[13px] font-semibold transition-all ${
                      peopleCount === preset
                        ? "border-white/30 bg-[#FAFAFA] text-[#08080A]"
                        : "border-white/[0.08] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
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
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{isEs ? "Atrás" : "Back"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-[14px]"
                >
                  <span>{isEs ? "Siguiente" : "Next"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: Caller / Organizer Cut % */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-[18px] font-semibold tracking-tight text-[#FAFAFA]">
                  {isEs
                    ? "¿Qué % te quedas tú / caller?"
                    : "What % do you / the caller keep?"}
                </h3>
                <p className="mt-1 text-[13px] text-[#98989F]">
                  {isEs
                    ? "Elige un porcentaje rápido o escribe uno manual."
                    : "Pick a quick percentage or enter a custom value."}
                </p>
              </div>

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
                      className={`tabular-nums rounded-xl border py-3.5 text-[16px] font-bold transition-all active:scale-[0.97] ${
                        selected
                          ? "border-[#E2B866]/50 bg-[#FAFAFA] text-[#08080A] shadow-md"
                          : "border-white/[0.08] bg-[#17171A] text-[#FAFAFA] hover:border-white/[0.2]"
                      }`}
                    >
                      {pct}%
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCallerManualMode(true)}
                  className={`rounded-xl border py-3.5 text-[13.5px] font-semibold transition-all active:scale-[0.97] ${
                    callerManualMode
                      ? "border-[#E2B866]/50 bg-[#FAFAFA] text-[#08080A] shadow-md"
                      : "border-white/[0.08] bg-[#17171A] text-[#98989F] hover:border-white/[0.2] hover:text-[#FAFAFA]"
                  }`}
                >
                  {isEs ? "Manual" : "Custom"}
                </button>
              </div>

              {callerManualMode && (
                <div className="relative">
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    autoFocus
                    value={callerPct}
                    onChange={(e) =>
                      setCallerPct(
                        Math.min(50, Math.max(0, Number(e.target.value) || 0)),
                      )
                    }
                    className="no-spinners wl-input tabular-nums w-full rounded-xl py-3 pr-10 pl-4 text-[18px] font-bold text-[#FAFAFA]"
                  />
                  <Percent className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#98989F]" />
                </div>
              )}

              <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#111113]/80 px-4 py-3 text-[13px]">
                <span className="text-[#98989F]">
                  {isEs ? "Parte para caller" : "Caller share"}
                </span>
                <span className="tabular-nums font-semibold text-[#E2B866]">
                  {formatSilver(summary.callerSilver, language)} silver
                </span>
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{isEs ? "Atrás" : "Back"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-[14px]"
                >
                  <span>{isEs ? "Siguiente" : "Next"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: Scouts? */}
          {step === 4 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-[18px] font-semibold tracking-tight text-[#FAFAFA]">
                  {isEs ? "¿Hubo scouts?" : "Were there any scouts?"}
                </h3>
                <p className="mt-1 text-[13px] text-[#98989F]">
                  {isEs
                    ? "Si no hubo scouts, pasa directo a la tarjeta final."
                    : "Choose No to jump straight to the final summary card."}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setHasScouts(false);
                    setStep(5);
                  }}
                  className={`rounded-xl border px-4 py-4 text-center transition-all active:scale-[0.98] ${
                    !hasScouts
                      ? "border-white/[0.16] bg-[#17171A] text-[#FAFAFA] hover:bg-white/[0.1]"
                      : "border-white/[0.08] bg-[#111113] text-[#98989F] hover:text-[#FAFAFA]"
                  }`}
                >
                  <div className="text-[16px] font-bold">No</div>
                  <div className="mt-0.5 text-[12px] text-[#98989F]">
                    {isEs ? "Ir al resumen" : "Go to summary"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setHasScouts(true)}
                  className={`rounded-xl border px-4 py-4 text-center transition-all active:scale-[0.98] ${
                    hasScouts
                      ? "border-[#E2B866]/50 bg-[#E2B866]/14 text-[#FAFAFA]"
                      : "border-white/[0.08] bg-[#111113] text-[#98989F] hover:border-white/[0.16] hover:text-[#FAFAFA]"
                  }`}
                >
                  <div className="flex items-center justify-center gap-1.5 text-[16px] font-bold">
                    <Eye className="h-4 w-4 text-[#E2B866]" />
                    <span>{isEs ? "Sí" : "Yes"}</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-[#98989F]">
                    {isEs ? "Indicar pago" : "Set payout"}
                  </div>
                </button>
              </div>

              {hasScouts && (
                <div className="wl-animate-fade space-y-4 rounded-xl border border-white/[0.08] bg-[#111113]/85 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-[#FAFAFA]">
                      {isEs ? "¿Cuántos scouts?" : "How many scouts?"}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {[1, 2, 3].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setScoutCount(n)}
                          className={`tabular-nums h-8 w-9 rounded-lg text-[13px] font-semibold transition-colors ${
                            scoutCount === n
                              ? "bg-[#FAFAFA] text-[#08080A]"
                              : "border border-white/[0.08] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={scoutCount}
                        onChange={(e) =>
                          setScoutCount(
                            Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                          )
                        }
                        className="no-spinners wl-input tabular-nums h-8 w-14 rounded-lg px-2 text-center text-[13px] font-semibold"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/[0.08] bg-[#08080A] p-1">
                    <button
                      type="button"
                      onClick={() => setScoutPayKind("fixed")}
                      className={`rounded-md py-1.5 text-[12.5px] font-semibold transition-colors ${
                        scoutPayKind === "fixed"
                          ? "bg-[#FAFAFA] text-[#08080A]"
                          : "text-[#98989F] hover:text-[#FAFAFA]"
                      }`}
                    >
                      {isEs ? "Pago fijo c/u" : "Fixed each"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setScoutPayKind("percent")}
                      className={`rounded-md py-1.5 text-[12.5px] font-semibold transition-colors ${
                        scoutPayKind === "percent"
                          ? "bg-[#FAFAFA] text-[#08080A]"
                          : "text-[#98989F] hover:text-[#FAFAFA]"
                      }`}
                    >
                      {isEs ? "Porcentaje total" : "Total %"}
                    </button>
                  </div>

                  {scoutPayKind === "fixed" ? (
                    <div className="space-y-2.5">
                      <SilverInput
                        value={scoutFixedPerScout}
                        onChange={setScoutFixedPerScout}
                        language={language}
                        suffixLabel="silver"
                        className="wl-input tabular-nums w-full rounded-lg py-2.5 pr-16 pl-3.5 text-[16px] font-bold text-[#E2B866]"
                        ariaLabel={
                          isEs ? "Pago fijo por scout" : "Fixed pay per scout"
                        }
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="tabular-nums text-[12px] text-[#98989F]">
                          {formatSilver(scoutFixedPerScout, language)} silver
                          {scoutFixedPerScout >= 1_000
                            ? ` · ${formatCompactSilver(scoutFixedPerScout, language)}`
                            : ""}
                          {scoutCount > 1
                            ? ` (${formatSilver(summary.scoutsTotalSilver, language)} total)`
                            : ""}
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {[500_000, 1_000_000, 1_500_000, 2_000_000].map(
                            (v) => (
                              <button
                                key={v}
                                type="button"
                                onClick={() => setScoutFixedPerScout(v)}
                                className={`tabular-nums rounded-md border px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                                  scoutFixedPerScout === v
                                    ? "border-white/25 bg-[#FAFAFA] text-[#08080A]"
                                    : "border-white/[0.08] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
                                }`}
                              >
                                {formatCompactSilver(v, language)}
                              </button>
                            ),
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-4 gap-1.5">
                        {[5, 10, 15].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setScoutTotalPct(pct)}
                            className={`tabular-nums rounded-lg border py-2 text-[13px] font-semibold ${
                              scoutTotalPct === pct
                                ? "border-[#E2B866]/50 bg-[#FAFAFA] text-[#08080A]"
                                : "border-white/[0.08] bg-[#17171A] text-[#98989F] hover:text-[#FAFAFA]"
                            }`}
                          >
                            {pct}%
                          </button>
                        ))}
                        <input
                          type="number"
                          min={0}
                          max={50}
                          value={scoutTotalPct}
                          onChange={(e) =>
                            setScoutTotalPct(
                              Math.min(
                                50,
                                Math.max(0, Number(e.target.value) || 0),
                              ),
                            )
                          }
                          className="no-spinners wl-input tabular-nums rounded-lg px-2 py-2 text-center text-[13px] font-semibold"
                        />
                      </div>
                      <div className="tabular-nums flex items-center justify-between text-[12px] text-[#98989F]">
                        <span>
                          {isEs ? "Cada scout recibe" : "Each scout gets"}
                        </span>
                        <span className="font-semibold text-[#E2B866]">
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
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{isEs ? "Atrás" : "Back"}</span>
                </button>
                {hasScouts && (
                  <button
                    type="button"
                    onClick={() => setStep(5)}
                    className="wl-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-[14px]"
                  >
                    <span>{isEs ? "Ver resumen" : "View summary"}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* STEP 5: Final Screenshot-Ready Discord Card */}
          {step === 5 && (
            <div className="space-y-4">
              <SplitSummaryCard data={cardData} language={language} />

              {/* Footer Buttons (outside screenshot frame) */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{isEs ? "Editar" : "Edit"}</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleCopySummary()}
                    className="wl-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13.5px]"
                  >
                    {copied ? (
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
                    disabled={saving}
                    onClick={() => void handleDone()}
                    className="wl-btn-secondary rounded-xl px-3.5 py-2 text-[13px]"
                  >
                    {isEs ? "Listo" : "Done"}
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
