import { useState } from "react";
import { Check, Copy, Download, Image as ImageIcon } from "lucide-react";
import { PandoraShieldMark } from "./TopNav";
import {
  activityBanners,
  copyReceiptImage,
  downloadReceiptPng,
  formatParticipantAdjustment,
  formatReceiptDiscordText,
  participantRoleLabel,
  pendingReturns,
  receiptBreakdown,
  type SplitReceiptData,
} from "../lib/splitReceipt";
import { activityLabel, formatSilver, serverLabel } from "../lib/i18n";
import { copyToClipboard } from "../lib/tauri";
import type { ActivityProfile, Language } from "../types/pandora";

export function ActivityBackdrop({ activity }: { activity: ActivityProfile }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <div
        className="absolute inset-x-0 top-1/2 h-[180%] -translate-y-1/2 bg-cover bg-center"
        style={{ backgroundImage: `url("${activityBanners[activity]}")` }}
      />
      <div className="absolute inset-0 bg-[linear-gradient(90deg,#161B26F5,#161B2699_58%,#161B26ED)]" />
    </div>
  );
}

export function SplitSummaryCard({
  data,
  language,
}: {
  data: SplitReceiptData;
  language: Language;
}) {
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  const { ledger, bonuses, redistributed, total, remainder, deficit } =
    receiptBreakdown(data, language);
  const title = data.title || activityLabel(data.activity, language);
  const identity = [
    "Pandora",
    data.guildName,
    data.server && serverLabel(data.server, language),
  ].filter(Boolean).join(" · ");
  const column = (lines: typeof ledger) => (
    <dl className="space-y-2">
      {lines.map((line) => (
        <div key={line.label} className="flex items-baseline justify-between gap-2">
          <dt className="text-zinc-400">{line.label}</dt>
          <dd className="font-display shrink-0 text-[13px] font-semibold">
            {line === redistributed && line.amount > 0 && "+"}
            {fmt(line.amount)}
          </dd>
        </div>
      ))}
    </dl>
  );
  return (
    <article
      className="@container flex flex-auto flex-col overflow-clip rounded-xl bg-[#161B26] bg-cover bg-center text-zinc-100 tabular-nums"
      style={{ backgroundImage: `url("${activityBanners[data.activity]}")` }}
    >
      <header className="bg-[linear-gradient(180deg,#161B2699,#161B267A_45%,#161B2699_82%,#161B26DB)] p-4 [text-shadow:0_1px_3px_#161B26] 2xl:p-5">
        <div className="flex items-center gap-3">
          <PandoraShieldMark size={36} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-zinc-200" title={identity}>
              {identity}
            </div>
            <h2 className="truncate text-[17px] font-semibold" title={title}>{title}</h2>
          </div>
          <div className="shrink-0 text-right">
            <div className="font-display text-sm font-medium">{data.folioId}</div>
            <time className="text-[11px] text-zinc-200">{data.utcStamp}</time>
          </div>
        </div>
        <dl className="mt-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <dt className="text-xs text-zinc-200">
              {es ? "Pago por persona · plata" : "Pay per player · silver"}
            </dt>
            <dd className="font-display mt-1.5 text-[clamp(30px,8cqw,44px)] leading-none font-bold text-white tabular-nums">
              {fmt(data.perPerson)}
            </dd>
          </div>
          <div className="text-right">
            <dt className="text-xs text-zinc-200">{es ? "Participantes" : "Participants"}</dt>
            <dd className="font-display mt-1 text-2xl font-semibold">{data.players}</dd>
          </div>
        </dl>
      </header>
      <div className="flex-auto bg-[linear-gradient(180deg,#161B26DB,#161B26E6)] px-3 pb-3">
        <div className="grid gap-2 px-1 py-4 text-xs @[490px]:grid-cols-2 @[490px]:gap-6">
          {column(ledger)}
          {column(data.remainder === undefined ? bonuses : [...bonuses, remainder])}
        </div>
        <dl className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.06] px-3 py-2 text-[13px] font-semibold">
          <dt>{total.label}</dt>
          <dd className="font-display text-lg font-bold">{fmt(total.amount)}</dd>
        </dl>
        {deficit.amount > 0 && (
          <p className="mt-2 text-xs text-[#D9535F]">
            {deficit.label} · {fmt(deficit.amount)}
          </p>
        )}
        {data.missingPlayers.length > 0 && (
          <p className="mt-2 text-xs text-[#D9535F]">{pendingReturns(data, language)}</p>
        )}
        {!!data.participants?.length && (
          <table className="mt-3 w-full table-fixed text-left text-[13px]">
            <thead className="sticky top-0 bg-[#161B26]/90 text-xs text-zinc-300">
              <tr className="[&>th]:py-2 [&>th]:font-medium">
                <th className="w-[34%] pl-2">{es ? "Jugador" : "Player"}</th>
                <th>{es ? "Ajustes" : "Adjustments"}</th>
                <th className="w-[31%] pr-2 text-right">{es ? "Pago final" : "Final payout"}</th>
              </tr>
            </thead>
            <tbody>
              {data.participants.map((p, index) => (
                <tr key={index} className="even:bg-white/[0.025] [&>td]:py-2.5">
                  <td className="px-2">
                    <div className="truncate font-semibold" title={p.name}>{p.name}</div>
                    <div className="text-xs text-zinc-300">{participantRoleLabel(p.role, language)}</div>
                  </td>
                  <td className="text-xs wrap-anywhere text-zinc-300">
                    {formatParticipantAdjustment(p, language)}
                    {!!p.unpaidDebt && (
                      <div className="text-[#D9535F]">
                        {es ? "Deuda" : "Debt"} · {fmt(p.unpaidDebt)}
                      </div>
                    )}
                  </td>
                  <td className="font-display pr-2 text-right text-[15px] font-semibold wrap-anywhere">
                    {fmt(p.finalPayout)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </article>
  );
}

type ExportType = "discord" | "png" | "image";

export function ReceiptExportActions({
  data,
  language,
  disabled,
  onNotify,
  onExport,
  onBusy,
}: {
  data: SplitReceiptData | null;
  language: Language;
  disabled?: boolean;
  onNotify: (message: string) => void;
  onExport?: (receipt: SplitReceiptData) => Promise<boolean>;
  onBusy?: (busy: boolean) => void;
}) {
  const es = language === "es";
  const [done, setDone] = useState<ExportType | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(kind: ExportType) {
    if (!data || busy) return;
    setBusy(true);
    onBusy?.(true);
    try {
      const ok =
        kind === "discord"
          ? await copyToClipboard(formatReceiptDiscordText(data, language))
          : kind === "png"
            ? await downloadReceiptPng(data, language)
            : await copyReceiptImage(data, language);
      if (!ok) throw new Error();
      if (onExport && !(await onExport(data))) return;
      setDone(kind);
      setTimeout(() => setDone(null), 1800);
    } catch {
      onNotify(
        es
          ? "No se pudo exportar el comprobante."
          : "Could not export receipt.",
      );
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }
  const button =
    "flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-xs 2xl:text-[13px] [&>svg]:shrink-0";
  return (
    <div className="flex gap-2">
      <button
        type="button"
        className={button + " wl-btn-secondary"}
        disabled={disabled || busy}
        onClick={() => void run("discord")}
      >
        {done === "discord" ? <Check size={15} /> : <Copy size={15} />}
        {es ? "Copiar resumen Discord" : "Copy Discord summary"}
      </button>
      <button
        type="button"
        className={button + " wl-gold-action"}
        disabled={disabled || busy}
        onClick={() => void run("png")}
      >
        {done === "png" ? <Check size={15} /> : <Download size={15} />}
        {es ? "Descargar comprobante PNG" : "Download PNG receipt"}
      </button>
      {!onExport && (
        <button
          type="button"
          className="wl-btn-secondary rounded-lg px-3"
          title={es ? "Copiar imagen" : "Copy image"}
          disabled={busy}
          onClick={() => void run("image")}
        >
          {done === "image" ? <Check size={16} /> : <ImageIcon size={16} />}
        </button>
      )}
    </div>
  );
}
