import { Check, Copy, Download, Image as ImageIcon, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { resolveReceiptBanner, type BannerFrame } from "../lib/bannerCatalog";
import { TEXT } from "../lib/i18n";
import { copyReceiptImage, downloadReceiptPng, previewReceipt, type ReceiptPreview } from "../lib/receiptPng";
import {
    activityBanners,
    computeReceiptLayoutFromData,
    formatReceiptDiscordText,
    type SplitReceiptData,
} from "../lib/splitReceipt";
import { copyToClipboard, exportFolderNotice } from "../lib/tauri";
import { isTauriRuntime } from "../lib/webAdapter.ts";
import type { ActivityProfile, Language } from "../types/endurance";
import { BannerArt, CardArt } from "./BannerArt";

export function ActivityBackdrop({ activity }: { activity: ActivityProfile }) {
    return (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
            <CardArt src={activityBanners[activity]} className="opacity-40" />
            <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(10,14,22,0.82),rgba(10,14,22,0.44)_58%,rgba(10,14,22,0.76))]" />
        </div>
    );
}

export function SplitSummaryCard({
    data,
    language,
    editor,
}: {
    data: SplitReceiptData | null;
    language: Language;
    editor?: { src: string; frame: BannerFrame; onFrame: (frame: BannerFrame) => void };
}) {
    const t = TEXT[language];
    const enlarged = useRef<HTMLDialogElement>(null);
    const [preview, setPreview] = useState<(ReceiptPreview & { data: SplitReceiptData; language: Language }) | null>(
        null,
    );
    const [error, setError] = useState(false);
    const [zoomed, setZoomed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!data) {
            setPreview(null);
            setError(false);
            return;
        }
        if (preview?.data === data && preview.language === language && !error) return;
        let active = true;
        setError(false);
        // Keep the current art, geometry and foreground together until the next PNG is decoded.
        const render = () => {
            if (!isTauriRuntime()) {
                setError(true);
                return;
            }
            void previewReceipt(data, language)
                .then(async result => {
                    if (!active) return;
                    const image = new Image();
                    image.src = "data:image/png;base64," + result.png;
                    await image.decode();
                    if (active) setPreview({ ...result, data, language });
                })
                .catch(() => {
                    if (active) setError(true);
                });
        };
        // Only debounce edits when a decoded receipt is already visible.
        const timer = preview ? setTimeout(render, 70) : undefined;
        if (!preview) render();
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [data, language, attempt, preview]);
    const displayed = preview?.data ?? data;
    const art =
        editor ?? (displayed && resolveReceiptBanner(displayed.activity, activityBanners, displayed.background));
    const sharedLayout = useMemo(() => (data ? computeReceiptLayoutFromData(data, language) : null), [data, language]);
    const current = preview?.data === data && preview?.language === language;
    const layout = preview?.layout ?? sharedLayout;
    const tallPoster = !!layout && layout.height > layout.width * 1.8;
    if (!preview && !editor) {
        return error ? (
            <button
                type="button"
                className="wl-btn-secondary mx-auto rounded-lg px-4 py-2 text-sm"
                onClick={() => setAttempt(n => n + 1)}
            >
                {t.retryReceipt}
            </button>
        ) : (
            <p role="status" className="py-6 text-center text-sm text-zinc-300">
                {t.receiptPreparing}
            </p>
        );
    }
    const card = (large: boolean) => (
        <article
            className={`relative isolate shrink-0 overflow-hidden rounded-xl bg-black/20 ${
                editor && !tallPoster ? "mx-auto w-full" : "w-full"
            }`}
            style={{ aspectRatio: layout ? layout.width + " / " + layout.height : "1000 / 820" }}
            aria-busy={!!data && !current && !error}
        >
            {art && <BannerArt {...art} />}
            {preview && (
                <img
                    className="pointer-events-none absolute inset-0 z-10 size-full"
                    alt={formatReceiptDiscordText(preview.data, preview.language)}
                    src={"data:image/png;base64," + preview.png}
                    draggable={false}
                    onError={() => setError(true)}
                />
            )}
            {preview && !editor && (
                <button
                    type="button"
                    aria-label={large ? t.closeReceipt : t.zoomReceipt}
                    className={`absolute inset-0 z-20 rounded-xl focus-visible:ring-2 focus-visible:ring-inset ${large ? "cursor-zoom-out" : "cursor-zoom-in"}`}
                    onClick={() => {
                        if (large) enlarged.current?.close();
                        else {
                            setZoomed(true);
                            enlarged.current?.showModal();
                        }
                    }}
                />
            )}
            {error &&
                (isTauriRuntime() ? (
                    <button
                        type="button"
                        className="absolute bottom-3 left-3 z-30 rounded-lg border border-white/15 bg-[#0f1117] px-4 py-2 text-sm"
                        onClick={() => setAttempt(n => n + 1)}
                    >
                        {t.retryReceipt}
                    </button>
                ) : (
                    <p
                        role="status"
                        className="absolute bottom-3 left-3 z-30 rounded-lg border border-white/15 bg-[#0f1117]/90 px-4 py-2 text-xs text-zinc-200"
                    >
                        {language === "es"
                            ? "Vista PNG disponible en la app de escritorio"
                            : "PNG preview is available in the desktop app"}
                    </p>
                ))}
        </article>
    );
    return (
        <>
            {card(false)}
            {!editor && (
                <dialog
                    ref={enlarged}
                    aria-label={t.receiptTitle}
                    className="endurance-scrim m-auto max-h-[94vh] overflow-auto rounded-xl bg-transparent p-0 text-white"
                    style={{ width: "min(94vw, " + (layout && layout.columns > 1 ? layout.width : 880) + "px)" }}
                    onCancel={e => e.stopPropagation()}
                    onClose={() => setZoomed(false)}
                    onMouseDown={e => e.stopPropagation()}
                    onClick={e => {
                        e.stopPropagation();
                        if (e.target === e.currentTarget) e.currentTarget.close();
                    }}
                >
                    <button
                        type="button"
                        aria-label={t.closeReceipt}
                        className="absolute top-2 right-2 z-30 rounded-full border border-white/15 bg-slate-900/75 p-1.5 text-zinc-100 hover:text-white"
                        onClick={() => enlarged.current?.close()}
                    >
                        <X size={15} />
                    </button>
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
    const [busy, setBusy] = useState<ExportType | null>(null);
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
        setBusy(kind);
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
            onNotify(es ? "No se pudo exportar el comprobante." : "Could not export receipt.");
        } finally {
            exporting.current = false;
            setBusy(null);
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
                disabled={!data || disabled || !!busy}
                onClick={() => void run("discord")}
            >
                {done === "discord" ? <Check size={15} /> : <Copy size={15} />}
                {es ? "Copiar resumen Discord" : "Copy Discord summary"}
            </button>
            <button
                type="button"
                className={button + " wl-pearl-action"}
                disabled={!data || disabled || !!busy || !isTauriRuntime()}
                title={
                    !isTauriRuntime()
                        ? es
                            ? "Disponible en la app de escritorio"
                            : "Available in the desktop app"
                        : undefined
                }
                onClick={() => void run("png")}
            >
                {done === "png" ? <Check size={15} /> : <Download size={15} />}
                {busy === "png"
                    ? TEXT[language].auditGenerating
                    : done === "png"
                      ? TEXT[language].auditSaved
                      : TEXT[language].downloadReceipt}
            </button>
            {!onExport && (
                <button
                    type="button"
                    className="wl-btn-secondary rounded-lg px-3"
                    title={es ? "Copiar imagen" : "Copy image"}
                    disabled={!data || disabled || !!busy || !isTauriRuntime()}
                    onClick={() => void run("image")}
                >
                    {done === "image" ? <Check size={16} /> : <ImageIcon size={16} />}
                </button>
            )}
        </div>
    );
}
