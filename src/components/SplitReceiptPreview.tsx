import { useState } from "react";
import { Check, Copy, Download, Image as ImageIcon } from "lucide-react";
import { GuildCrest } from "./GuildCrest";
import {
  copyReceiptImage,
  downloadReceiptPng,
  formatParticipantAdjustment,
  formatReceiptDiscordText,
  participantRoleLabel,
  pendingReturns,
  receiptBreakdown,
  type SplitReceiptData,
} from "../lib/splitReceipt";
import { formatSilver } from "../lib/i18n";
import { copyToClipboard } from "../lib/tauri";
import type { Language } from "../types/pandora";

export function SplitSummaryCard({
  data,
  language,
}: {
  data: SplitReceiptData;
  language: Language;
}) {
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  const { ledger, bonuses, total, remainder, deficit } = receiptBreakdown(
    data,
    language,
  );
  const column = (lines: typeof ledger) => (
    <dl>
      {lines.map((line) => (
        <div
          key={line.label}
          className="flex items-baseline justify-between gap-1"
        >
          <dt className="text-zinc-400">{line.label}</dt>
          <dd className="shrink-0 font-semibold">{fmt(line.amount)}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-3 2xl:pb-5">
        <div className="flex min-w-0 items-center gap-2">
          {data.guildName && <GuildCrest name={data.guildName} size={34} />}
          <div className="min-w-0">
            <h2 className="truncate text-[17px] font-semibold 2xl:text-[19px]">
              {data.guildName || (es ? "Comprobante" : "Receipt")}
            </h2>
            <div
              className="truncate text-[11px] text-zinc-400"
              title={data.title}
            >
              {data.title}
            </div>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-display text-sm font-medium">{data.folioId}</div>
          <div className="text-[11px] text-zinc-400">{data.utcStamp}</div>
        </div>
      </div>
      <dl className="flex items-end justify-between gap-2 py-4 2xl:py-6">
        <div>
          <dt className="text-xs font-medium text-zinc-300">
            {es ? "Pago por persona" : "Pay per player"}
          </dt>
          <dd className="font-display mt-1.5 text-[clamp(32px,2.7vw,40px)] leading-none font-bold text-[#D4B475]">
            {fmt(data.perPerson)}
          </dd>
        </div>
        <div className="text-right">
          <dt className="text-xs text-zinc-400">
            {es ? "Participantes" : "Participants"}
          </dt>
          <dd className="font-display mt-1 text-[24px] leading-none font-semibold">
            {data.players}
          </dd>
        </div>
      </dl>
      <div className="split-breakdown border-y border-white/[0.08] py-2.5 text-xs leading-[1.9] 2xl:py-4 2xl:text-[13px] 2xl:leading-[2]">
        {column(ledger)}
        {column(
          data.remainder === undefined ? bonuses : [...bonuses, remainder],
        )}
      </div>
      <dl className="flex items-center justify-between gap-2 py-2.5 text-[13px] font-semibold 2xl:py-4">
        <dt>{total.label}</dt>
        <dd className="font-display text-[17px] font-bold">
          {fmt(total.amount)}
        </dd>
      </dl>
      {deficit.amount > 0 && (
        <p className="mb-2 text-xs text-[#D9535F]">
          {deficit.label} · {fmt(deficit.amount)}
        </p>
      )}
      <div className="min-h-28 flex-1 overflow-y-auto">
        {data.missingPlayers.length > 0 && (
          <p className="mb-2 text-xs text-[#D9535F]">
            {pendingReturns(data, language)}
          </p>
        )}
        {!!data.participants?.length && (
          <table className="w-full table-fixed text-left text-[12px] 2xl:text-[13px]">
            <thead className="sticky top-0 bg-[#16161A] text-[11px] text-zinc-400">
              <tr className="[&>th]:py-2 [&>th]:font-medium">
                <th className="w-[30%] pl-2">{es ? "Jugador" : "Player"}</th>
                <th className="w-[18%]">{es ? "Rol" : "Role"}</th>
                <th>{es ? "Ajustes" : "Adjustments"}</th>
                <th className="w-[26%] pr-2 text-right">
                  {es ? "Pago final" : "Final payout"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.07]">
              {data.participants.map((p, index) => (
                <tr key={index} className="[&>td]:py-2 2xl:[&>td]:py-3">
                  <td className="truncate px-2 font-semibold" title={p.name}>
                    {p.name}
                  </td>
                  <td className="text-zinc-400">
                    {participantRoleLabel(p.role, language)}
                  </td>
                  <td className="text-[11px] wrap-anywhere text-zinc-400 2xl:text-xs">
                    {formatParticipantAdjustment(p, language)}
                    {!!p.unpaidDebt && (
                      <div className="text-[#D9535F]">
                        {es ? "Deuda" : "Debt"} · {fmt(p.unpaidDebt)}
                      </div>
                    )}
                  </td>
                  <td className="font-display pr-2 text-right text-sm font-semibold wrap-anywhere">
                    {fmt(p.finalPayout)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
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
