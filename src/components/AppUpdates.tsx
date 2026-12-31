import { ArrowRight, ArrowUpRight, Check, Download, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { version as installedVersion } from "../../package.json";
import enduranceLogoWebp from "../assets/endurance-logo.webp";
import { TEXT } from "../lib/i18n";
import { formatInstallerBytes } from "../lib/semver";
import {
    api,
    type AppUpdate,
    type AppUpdateAsset,
    type AppUpdateDownloadProgress,
    type AppUpdateDownloadResult,
} from "../lib/tauri";
import { isTauriRuntime, listenInRuntime } from "../lib/webAdapter.ts";
import type { Language } from "../types/endurance";

type CheckStatus = "idle" | "checking" | "current" | "unavailable" | "available";

const UPDATE_PROGRESS_EVENT = "endurance://update-download-progress";

function isValidAsset(asset: unknown): asset is AppUpdateAsset {
    if (!asset || typeof asset !== "object") return false;
    const candidate = asset as Record<string, unknown>;
    return (
        typeof candidate.name === "string" &&
        candidate.name.length > 0 &&
        typeof candidate.url === "string" &&
        candidate.url.length > 0 &&
        typeof candidate.platform === "string"
    );
}

function isValidUpdatePayload(result: { available: AppUpdate | null } | null): boolean {
    if (!result) return false;
    if (!result.available) return true;
    const u = result.available;
    if (typeof u.version !== "string" || typeof u.url !== "string" || !Array.isArray(u.highlights)) {
        return false;
    }
    if (u.asset !== undefined && u.asset !== null && !isValidAsset(u.asset)) {
        return false;
    }
    return true;
}

function assetBadgeLabel(asset: AppUpdateAsset, language: Language): string {
    const lower = asset.name.toLowerCase();
    const kind = lower.endsWith(".exe")
        ? ".exe"
        : lower.endsWith(".msi")
          ? ".msi"
          : lower.endsWith(".appimage")
            ? ".AppImage"
            : lower.endsWith(".deb")
              ? ".deb"
              : lower.endsWith(".rpm")
                ? ".rpm"
                : lower.endsWith(".dmg")
                  ? ".dmg"
                  : lower.endsWith(".tar.gz")
                    ? ".tar.gz"
                    : asset.platform;
    const size = formatInstallerBytes(asset.size, language);
    return size ? `${kind} · ${size}` : kind;
}

function savedFolderText(folder: string, language: Language): string {
    const t = TEXT[language];
    if (folder === "downloads") return t.updateDownloadedToDownloads;
    if (folder === "desktop") return t.updateDownloadedToDesktop;
    return t.updateDownloadedToHome;
}

export function useAppUpdates() {
    const [update, setUpdate] = useState<AppUpdate | null>(null);
    const [status, setStatus] = useState<CheckStatus>("idle");
    const [dismissed, setDismissed] = useState(false);
    const [open, setOpen] = useState(false);
    const sequence = useRef(0);
    const busy = useRef(false);
    const started = useRef(false);

    const check = useCallback(async (manual = true) => {
        if (busy.current || (!manual && started.current)) return;
        busy.current = started.current = true;
        const request = ++sequence.current;
        setStatus("checking");
        try {
            const result = await api.checkAppUpdate();
            if (request !== sequence.current) return;
            // A 404 before the first release and a network outage both return null.
            // Neither is a confirmed "up to date" result.
            if (!isValidUpdatePayload(result)) {
                setStatus("unavailable");
                return;
            }
            setUpdate(result!.available);
            setDismissed(false);
            setStatus(result!.available ? "available" : "current");
            if (manual && result!.available) setOpen(true);
        } catch {
            if (request === sequence.current) setStatus("unavailable");
        } finally {
            if (request === sequence.current) busy.current = false;
        }
    }, []);

    useEffect(() => {
        if (!isTauriRuntime()) return;
        const timer = window.setTimeout(() => void check(false), 3000);
        return () => {
            window.clearTimeout(timer);
            sequence.current++;
            busy.current = started.current = false;
        };
    }, [check]);

    return { update, status, check, dismissed, setDismissed, open, setOpen };
}

export type UpdateControls = ReturnType<typeof useAppUpdates>;

export function UpdatePill({ updates, language }: { updates: UpdateControls; language: Language }) {
    const { update, dismissed, setDismissed, setOpen } = updates;
    if (!update || dismissed) return null;
    const t = TEXT[language];
    const title = `${t.updateNewVersion} v${update.version}`;
    return (
        <div className="flex items-center rounded-full border border-white/[0.20] bg-white/[0.09] text-xs font-semibold text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]">
            <button
                type="button"
                className="inline-flex max-w-48 items-center gap-2 truncate rounded-full py-1.5 pl-3 pr-1.5 text-zinc-100 hover:text-white"
                title={title}
                onClick={() => setOpen(true)}
            >
                <span className="endurance-update-dot shrink-0" aria-hidden="true" />
                <span className="truncate">v{update.version}</span>
            </button>
            <button
                type="button"
                className="rounded-full p-1.5 text-zinc-300 hover:text-white"
                aria-label={t.updateDismissPill}
                onClick={() => setDismissed(true)}
            >
                <X size={13} />
            </button>
        </div>
    );
}

export function UpdateDialog({
    update,
    language,
    onClose,
    onNotify,
    preview = false,
}: {
    preview?: boolean;
    update: AppUpdate;
    language: Language;
    onClose: () => void;
    onNotify: (message: string) => void;
}) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const shellRef = useRef<HTMLDivElement>(null);
    const mounted = useRef(true);
    const [openingRelease, setOpeningRelease] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [progress, setProgress] = useState<AppUpdateDownloadProgress | null>(null);
    const [downloaded, setDownloaded] = useState<AppUpdateDownloadResult | null>(null);
    const t = TEXT[language];

    const isTauri = isTauriRuntime();
    const directAsset = isTauri && update.asset && update.tag ? update.asset : null;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useLayoutEffect(() => {
        const node = dialogRef.current;
        if (!node) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (!node.open) node.showModal();
        shellRef.current?.focus({ preventScroll: true });
        return () => {
            if (node.open) node.close();
            previous?.focus?.({ preventScroll: true });
        };
    }, []);

    const openReleasePage = useCallback(async () => {
        setOpeningRelease(true);
        try {
            await api.openExternalUrl(update.url);
            if (!mounted.current) return;
            onNotify(t.browserOpened);
            onClose();
        } catch {
            if (!mounted.current) return;
            onNotify(t.browserFailed);
            setOpeningRelease(false);
        }
    }, [onClose, onNotify, t.browserFailed, t.browserOpened, update.url]);

    const startDownload = useCallback(async () => {
        if (!directAsset || !update.tag) {
            await openReleasePage();
            return;
        }
        if (downloading) return;
        setDownloading(true);
        setDownloaded(null);
        setProgress({
            downloaded: 0,
            total: directAsset.size ?? null,
            percent: 0,
            stage: "downloading",
        });

        let unlisten: (() => void) | null = null;
        try {
            unlisten = await listenInRuntime<AppUpdateDownloadProgress>(UPDATE_PROGRESS_EVENT, payload => {
                if (mounted.current) {
                    setProgress(payload);
                }
            });
            const result = await api.downloadAppUpdate(update.tag, directAsset.name);
            if (!mounted.current) return;
            setDownloaded(result);
            setProgress({
                downloaded: result.bytes,
                total: result.bytes,
                percent: 100,
                stage: "done",
            });
            onNotify(`${savedFolderText(result.folder, language)} · ${result.filename}`);
        } catch {
            if (!mounted.current) return;
            setProgress(null);
            onNotify(t.updateDownloadFallback);
            try {
                await api.openExternalUrl(update.url);
            } catch {
                if (mounted.current) onNotify(t.browserFailed);
            }
        } finally {
            unlisten?.();
            if (mounted.current) setDownloading(false);
        }
    }, [
        directAsset,
        downloading,
        language,
        onNotify,
        openReleasePage,
        t.browserFailed,
        t.updateDownloadFallback,
        update.tag,
        update.url,
    ]);

    const progressRatio =
        progress && typeof progress.percent === "number" ? Math.max(0.03, Math.min(1, progress.percent / 100)) : null;

    return (
        <dialog
            ref={dialogRef}
            onCancel={event => {
                event.preventDefault();
                onClose();
            }}
            aria-labelledby="update-heading"
            className="endurance-modal-dialog m-0 h-screen max-h-none w-screen max-w-none bg-transparent p-0 text-white"
        >
            <div
                className="endurance-modal-scrim flex h-full w-full items-center justify-center p-4 sm:p-6"
                onClick={event => {
                    if (event.target === event.currentTarget) onClose();
                }}
            >
                <div
                    ref={shellRef}
                    data-modal-shell
                    tabIndex={-1}
                    className="endurance-obsidian-shell relative flex max-h-[min(86vh,700px)] w-[min(92vw,540px)] flex-col overflow-hidden rounded-3xl p-7 text-white sm:p-8"
                    onClick={event => event.stopPropagation()}
                >
                    <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-white/45 to-transparent"
                    />

                    <div className="flex items-start justify-between gap-4">
                        <div className="flex items-center gap-3.5 min-w-0">
                            <div className="size-12 shrink-0 overflow-hidden rounded-xl border border-white/[0.18] bg-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]">
                                <img
                                    src={enduranceLogoWebp}
                                    alt="Endurance"
                                    draggable={false}
                                    className="h-full w-full object-cover"
                                />
                            </div>
                            <div className="min-w-0">
                                <h2
                                    id="update-heading"
                                    className="font-display text-[22px] font-bold leading-tight tracking-tight text-white"
                                >
                                    {t.updateNewVersionAvailable}
                                </h2>
                                <p className="mt-0.5 text-[13px] text-zinc-300">
                                    {directAsset ? t.updateInstallerReady : t.updateChooseOnGitHub}
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="shrink-0 rounded-full p-2 text-zinc-300 hover:bg-white/10 hover:text-white"
                            aria-label={t.close}
                        >
                            <X size={18} />
                        </button>
                    </div>

                    <div className="mt-5 flex flex-wrap items-center gap-2.5">
                        <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.18] bg-white/[0.08] px-3.5 py-1.5 text-[13px] font-semibold tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                            <span className="text-zinc-300">v{installedVersion}</span>
                            <ArrowRight
                                size={14}
                                className="endurance-version-arrow text-zinc-200"
                                aria-hidden="true"
                            />
                            <span className="text-white">v{update.version}</span>
                        </div>
                        {directAsset && (
                            <span className="rounded-full border border-white/[0.12] bg-white/[0.04] px-3 py-1.5 text-[12px] font-medium text-zinc-300 tabular-nums">
                                {assetBadgeLabel(directAsset, language)}
                            </span>
                        )}
                    </div>

                    <div className="mt-6 min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-white/[0.08] pt-5">
                        <div className="text-[11.5px] font-semibold tracking-wider text-zinc-400 uppercase">
                            {t.updateHighlightsHeading}
                        </div>
                        {update.highlights.length > 0 ? (
                            <ul className="selectable-text mt-3 space-y-2.5 text-[13.5px] leading-relaxed text-zinc-100">
                                {update.highlights.map((line, i) => (
                                    <li key={i} className="flex items-start gap-2.5">
                                        <span
                                            aria-hidden="true"
                                            className="mt-2 size-1.5 shrink-0 rounded-full bg-zinc-300/80"
                                        />
                                        <span className="min-w-0 wrap-anywhere">{line}</span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="mt-3 text-[13.5px] text-zinc-300">{t.updateHighlightsEmpty}</p>
                        )}
                    </div>

                    {(downloading || downloaded) && (
                        <div className="mt-5 border-t border-white/[0.08] pt-4">
                            {downloaded ? (
                                <div className="endurance-update-check-pop flex items-start gap-3 rounded-xl border border-emerald-400/25 bg-emerald-500/[0.10] px-4 py-3">
                                    <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300">
                                        <Check size={13} strokeWidth={2.6} />
                                    </span>
                                    <div className="min-w-0 space-y-0.5 text-[13px]">
                                        <div className="font-semibold text-emerald-200">
                                            {savedFolderText(downloaded.folder, language)}
                                        </div>
                                        <div className="selectable-text truncate text-zinc-100">
                                            {downloaded.filename}
                                        </div>
                                        <div className="text-[12px] text-zinc-300">{t.updateDoneHint}</div>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between gap-3 text-[12.5px] tabular-nums">
                                        <span className="inline-flex items-center gap-2 font-medium text-zinc-100">
                                            <span className="endurance-update-orbit" aria-hidden="true" />
                                            {t.updateDownloading}
                                        </span>
                                        <span className="text-zinc-300">
                                            {progress?.percent != null
                                                ? `${progress.percent}%`
                                                : formatInstallerBytes(progress?.downloaded, language)}
                                            {progress?.total
                                                ? ` · ${formatInstallerBytes(progress.downloaded, language)} / ${formatInstallerBytes(progress.total, language)}`
                                                : ""}
                                        </span>
                                    </div>
                                    <div className="endurance-fame-track h-2 w-full rounded-full">
                                        {progressRatio !== null ? (
                                            <div
                                                className="endurance-update-progress-fill relative overflow-hidden"
                                                style={{ transform: `scaleX(${progressRatio})` }}
                                            >
                                                <span aria-hidden="true" className="endurance-fame-sheen" />
                                            </div>
                                        ) : (
                                            <div className="endurance-update-progress-indeterminate" />
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-5">
                        <div className="flex flex-wrap items-center gap-2.5">
                            {!downloaded ? (
                                <button
                                    type="button"
                                    disabled={downloading || openingRelease || (import.meta.env.DEV && preview)}
                                    onClick={() => void startDownload()}
                                    className="endurance-update-cta endurance-press relative inline-flex items-center gap-2 overflow-hidden rounded-full bg-zinc-100 px-5 py-2.5 text-[13.5px] font-semibold text-slate-950 hover:bg-white disabled:opacity-55"
                                >
                                    <span aria-hidden="true" className="endurance-update-sweep" />
                                    {directAsset ? (
                                        <Download size={15} className="relative z-[1]" />
                                    ) : (
                                        <ArrowUpRight size={16} className="relative z-[1]" />
                                    )}
                                    <span className="relative z-[1]">
                                        {directAsset ? t.updateDownloadInstaller : t.updateDownloadGitHub}
                                    </span>
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    disabled={openingRelease || (import.meta.env.DEV && preview)}
                                    onClick={() => void openReleasePage()}
                                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-full px-4.5 py-2.5 text-[13.5px]"
                                >
                                    <span>{t.updateOpenRelease}</span>
                                    <ArrowUpRight size={15} />
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={onClose}
                                className="wl-btn-secondary rounded-full px-4 py-2.5 text-[13.5px]"
                            >
                                {t.updateLater}
                            </button>
                        </div>

                        {directAsset && !downloaded && (
                            <button
                                type="button"
                                disabled={openingRelease || (import.meta.env.DEV && preview)}
                                onClick={() => void openReleasePage()}
                                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-zinc-300 hover:text-white disabled:opacity-50"
                            >
                                <span>{t.updateViewGitHub}</span>
                                <ArrowUpRight size={13} />
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </dialog>
    );
}
