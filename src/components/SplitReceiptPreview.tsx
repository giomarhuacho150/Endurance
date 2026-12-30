import { TEXT, formatSilver } from "../lib/i18n";
import { exportFolderNotice } from "../lib/tauri";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Download, Image as ImageIcon, X } from "lucide-react";
import { BannerArt, CardArt } from "./BannerArt";
import { resolveReceiptBanner, type BannerFrame } from "../lib/bannerCatalog";
import {
  activityBanners,
  receiptCell,
  computeReceiptLayoutFromData,
  formatParticipantAdjustment,
  formatReceiptDiscordText,
  type SplitParticipantPayout,
  type SplitReceiptData,
} from "../lib/splitReceipt";
import { copyReceiptImage, downloadReceiptPng, previewReceipt, type ReceiptPreview } from "../lib/receiptPng";
import { copyToClipboard } from "../lib/tauri";
import type { ActivityProfile, Language } from "../types/pandora";

export function ActivityBackdrop({ activity }: { activity: ActivityProfile }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
      <CardArt src={activityBanners[activity]} className="opacity-40" />
      <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(10,14,22,0.82),rgba(10,14,22,0.44)_58%,rgba(10,14,22,0.76))]" />
    </div>
  );
}

type PayoutAction = (player: SplitParticipantPayout, index: number) => ReactNode;

export function SplitSummaryCard({
  data,
  language,
  editor,
  renderPayout,
}: {
  data: SplitReceiptData | null;
  language: Language;
  editor?: { src: string; frame: BannerFrame; onFrame: (frame: BannerFrame) => void };
  renderPayout?: PayoutAction;
}) {
  const es = language === "es";
  const enlarged = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<(ReceiptPreview & { data: SplitReceiptData; language: Language }) | null>(null);
  const [loaded, setLoaded] = useState<string>();
  const [error, setError] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!data) {
      setPreview(null);
      setError(false);
      return;
    }
    let active = true;
    setError(false);
    setLoaded(undefined);
    // Show calculated payouts while the new foreground is being rasterized.
    const timer = setTimeout(() => {
      void previewReceipt(data, language).then(result => {
        if (active) setPreview({ ...result, data, language });
      }).catch(() => {
        if (active) setError(true);
      });
    }, 70);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [data, language, attempt]);
  const art = editor ?? (data && resolveReceiptBanner(data.activity, activityBanners, data.background));
  const sharedLayout = useMemo(
    () => (data ? computeReceiptLayoutFromData(data, language) : null),
    [data, language],
  );
  const current = preview?.data === data && preview?.language === language;
  const ready = current && preview?.png === loaded && !error;
  const layout = (current && preview?.layout) ? preview.layout : sharedLayout;
  const label = es ? "Ampliar comprobante" : "Enlarge receipt";
  const tallPoster = !!layout && layout.height > layout.width * 1.8;
  const card = (large: boolean) => (
    <article
      className={`relative isolate shrink-0 overflow-hidden rounded-xl bg-[#101014] ${
        editor && !tallPoster ? "mx-auto w-full" : "w-full"
      }`}
      style={{ aspectRatio: layout ? layout.width + " / " + layout.height : "1000 / 820" }}
      aria-busy={!!data && !ready && !error}
    >
      {art && <BannerArt {...art} />}
      {current && preview && !error && (
        <img
          className="pointer-events-none absolute inset-0 z-10 size-full"
          alt={formatReceiptDiscordText(preview.data, preview.language)}
          src={"data:image/png;base64," + preview.png}
          draggable={false}
          onLoad={() => setLoaded(preview.png)}
          onError={() => setError(true)}
        />
      )}
      {data && !ready && (
        <div className="absolute inset-0 z-10 overflow-y-auto bg-zinc-950/80 p-4 text-sm text-ice">
          <h3 className="font-display font-semibold">{data.title}</h3>
          <strong className="text-champagne">{formatSilver(data.distributable, language)}</strong>
          {error && (
            <button type="button" className="wl-btn-secondary ml-3 rounded-lg px-4 py-2 text-sm"
              onClick={() => setAttempt(n => n + 1)}>
              {TEXT[language].retryReceipt}
            </button>
          )}
          <ol className="mt-3 divide-y divide-white/10">
            {data.participants?.map(player => (
              <li key={player.name} className="flex justify-between gap-2 py-1">
                <span>{player.name}</span><span className={player.penaltySilver ? "text-crimson" : "text-champagne"}>{formatSilver(player.finalPayout, language)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {!large && !editor && ready && (
        <button type="button" aria-label={label} title={label}
          className="absolute inset-0 z-20 cursor-zoom-in rounded-xl focus-visible:ring-2 focus-visible:ring-inset"
          onClick={() => {
            setZoomed(true);
            enlarged.current?.showModal();
          }} />
      )}
      {!editor && ready && layout && layout.rows > 0 && renderPayout &&
        data?.participants?.map((player, index, list) => {
          const { column, row } = receiptCell(index, list.length, layout.columns);
          const right = layout.edge + layout.columnWidth +
            column * (layout.columnWidth + layout.gap);
          const y = layout.bodyY + row * layout.rowHeight;
          const hitWidth = Math.min(290, layout.columnWidth * 0.46);
          return (
            <div key={index} className="group absolute z-20 rounded-md hover:bg-white/10 focus-within:ring-1 focus-within:ring-zinc-200"
              title={formatParticipantAdjustment(player, language)}
              style={{
                left: (right - hitWidth) * 100 / layout.width + "%",
                top: y * 100 / layout.height + "%",
                width: hitWidth * 100 / layout.width + "%",
                height: layout.rowHeight * 100 / layout.height + "%",
              }}>
              {renderPayout(player, index)}
            </div>
          );
        })}
    </article>
  );
  return (
    <>
      {card(false)}
      {!editor && (
        <dialog ref={enlarged} aria-label={es ? "Comprobante de reparto" : "Loot split receipt"}
          className="pandora-scrim m-auto max-h-[94vh] overflow-auto rounded-xl bg-transparent p-0 text-white"
          style={{ width: "min(94vw, " + (layout && layout.columns > 1 ? layout.width : 880) + "px)" }}
          onCancel={e => e.stopPropagation()}
          onClose={() => setZoomed(false)}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) e.currentTarget.close(); }}>
          <button type="button" aria-label={es ? "Cerrar" : "Close"}
            className="absolute top-2 right-2 z-10 rounded-full border border-white/15 bg-slate-900/75 p-1.5 text-zinc-100 hover:text-white"
            onClick={() => enlarged.current?.close()}><X size={15} /></button>
          {zoomed && card(true)}
        </dialog>
      )}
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
  const exporting = useRef(false);
  useEffect(() => {
    if (!done) return;
    const timeout = setTimeout(() => setDone(null), 1800);
    return () => clearTimeout(timeout);
  }, [done]);
  async function run(kind: ExportType) {
    if (!data || disabled || exporting.current) return;
    exporting.current = true;
    setDone(null);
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
      const folder = exportFolderNotice(ok, es);
      if (folder) onNotify(folder);
      setDone(kind);
    } catch {
      onNotify(
        es
          ? "No se pudo exportar el comprobante."
          : "Could not export receipt.",
      );
    } finally {
      exporting.current = false;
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
        disabled={!data || disabled || busy}
        onClick={() => void run("discord")}
      >
        {done === "discord" ? <Check size={15} /> : <Copy size={15} />}
        {es ? "Copiar resumen Discord" : "Copy Discord summary"}
      </button>
      <button
        type="button"
        className={button + " wl-gold-action"}
        disabled={!data || disabled || busy}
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
          disabled={!data || disabled || busy}
          onClick={() => void run("image")}
        >
          {done === "image" ? <Check size={16} /> : <ImageIcon size={16} />}
        </button>
      )}
    </div>
  );
}
