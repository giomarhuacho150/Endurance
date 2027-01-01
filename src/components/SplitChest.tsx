import {
    ArrowLeft,
    Check,
    ChevronRight,
    ClipboardList,
    Download,
    RotateCcw,
    Search,
    SlidersHorizontal,
    X,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { copyAuditCard, downloadAuditCard, type AuditCardData } from "../lib/auditCard";
import {
    addCombatLoss,
    auditKey,
    auditRows,
    deliveryLabel,
    itemName,
    lootOverview,
    removeCombatLoss,
    resolveAuditIconId,
    reviewPlayers,
    withdrawalLabel,
    type PlayerReview,
} from "../lib/chestReview";
import { activityLabel, formatCompactSilver, formatSilver, TEXT } from "../lib/i18n";
import {
    auditPendingReturns,
    chestLogIsStale,
    formatDetectedWindowLabel,
    formatWindowClockRange,
    isValidUtcRangeInput,
    pickAutoDetectedWindow,
    reviewPartyChest,
    type AuditWindow,
    type PartyAuditSource,
} from "../lib/partyAudit";
import { pickupsSince } from "../lib/partyHistory";
import { downloadAuditPng } from "../lib/receiptPng";
import { auditReceiptSpec, type ReceiptMissingPlayer } from "../lib/splitReceipt";
import { api, exportFolderNotice } from "../lib/tauri";
import { isTauriRuntime } from "../lib/webAdapter.ts";
import { personalLoot } from "../lib/zvz";
import type {
    ActivityProfile,
    AuditItemRecord,
    AuditReport,
    ChestDetectedWindow,
    ChestParseResult,
    Language,
    NontradableTotal,
    PartyLootFeedItem,
} from "../types/endurance";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { ChestPlayerDetails } from "./ChestPlayerDetails";
import { GlassSelect } from "./GlassSelect";
import { useChestPages } from "./useChestPages";

export interface SplitChestSnapshot extends PartyAuditSource {
    sample?: boolean;
    officer?: boolean;
    zone?: string | null;
    activeParty?: string[];
    guildName?: string;
    initialReview?: boolean;
    objectives?: number;
    raw: string;
    pages?: number;
    tolerance?: number;
    filter: AuditWindow;
    feed: PartyLootFeedItem[];
    activity: ActivityProfile;
}

const statuses = [
    ["Pendiente", "Pending", "#e05d6f"],
    ["Con pérdidas", "With losses", "#E2E8F0"],
    ["Entregado", "Delivered", "#65C89C"],
    [TEXT.es.chestClearing, TEXT.en.chestClearing, "#CBD5E1"],
] as const;

function normalizeCatalogMatch(value: string): string {
    return value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase();
}

type WindowSelection =
    | { kind: "auto" }
    | { kind: "all" }
    | { kind: "window"; id: string; start: string; end: string }
    | { kind: "custom"; start: string; end: string };

type ReviewTab = "missing" | "all" | "delivered";

interface CardThumbnail {
    key: string;
    name: string;
    iconId: string;
    quality: number;
    countLabel: string;
    isAlert: boolean;
    tooltip: string;
}

interface ChestProps {
    active: boolean;
    chest: SplitChestSnapshot;
    language: Language;
    selectedActivity?: ActivityProfile;
    objectives?: number;
    onReturn: () => void;
    onLoadSample?: () => void;
    onSync: (pending: ReceiptMissingPlayer[], bound: NontradableTotal[]) => void;
}

function buildCardThumbnails(
    row: PlayerReview,
    catalog: Record<string, string>,
    language: Language,
): { visible: CardThumbnail[]; overflow: number } {
    const es = language === "es";
    const clearingLabel = TEXT[language].chestClearing;
    const thumbs: CardThumbnail[] = [];

    for (const item of row.items) {
        if (item.quantity_missing <= 0) continue;
        const iconId = resolveAuditIconId(item.item_id, item.item_name, item.enchantment, catalog);
        const label = itemName(item);
        const isClearing = Boolean(item.clearing_sweep);
        thumbs.push({
            key: `miss-${item.item_key}`,
            name: label,
            iconId,
            quality: item.quality || 1,
            countLabel: `−${item.quantity_missing}`,
            isAlert: !isClearing,
            tooltip: isClearing
                ? `${label} · ${clearingLabel} ×${item.quantity_missing}`
                : `${label} · ${es ? "Falta" : "Missing"} ×${item.quantity_missing}`,
        });
    }

    for (const w of row.withdrawals) {
        const iconId = resolveAuditIconId(w.item_id, w.item_name, w.enchantment, catalog);
        const label = itemName(w);
        const isClearing = Boolean(w.clearing_sweep);
        thumbs.push({
            key: `wd-${w.item_name}-${w.enchantment}-${w.quality ?? 0}-${w.timestamp}`,
            name: label,
            iconId,
            quality: w.quality || 1,
            countLabel: `−${w.net_withdrawn}`,
            isAlert: !isClearing,
            tooltip: isClearing
                ? `${label} · ${clearingLabel} ×${w.net_withdrawn}`
                : `${label} · ${withdrawalLabel(w.net_withdrawn, language)}`,
        });
    }

    for (const item of row.items) {
        if (item.quantity_missing > 0) continue;
        const qty =
            item.quantity_deposited || item.quantity_resolved || item.quantity_lost_on_death || item.quantity_looted;
        if (qty <= 0) continue;
        const iconId = resolveAuditIconId(item.item_id, item.item_name, item.enchantment, catalog);
        const label = itemName(item);
        const statusText = item.quantity_deposited
            ? es
                ? "Depositado"
                : "Deposited"
            : item.quantity_lost_on_death
              ? TEXT[language].chestLostCombat
              : es
                ? "Devuelto"
                : "Returned";
        thumbs.push({
            key: `ok-${item.item_key}`,
            name: label,
            iconId,
            quality: item.quality || 1,
            countLabel: `×${qty}`,
            isAlert: false,
            tooltip: `${label} · ${statusText} ×${qty}`,
        });
    }

    const MAX_THUMBS = 6;
    return {
        visible: thumbs.slice(0, MAX_THUMBS),
        overflow: Math.max(0, thumbs.length - MAX_THUMBS),
    };
}

export const SplitChest = memo(function SplitChest({
    active,
    chest,
    language,
    selectedActivity,
    objectives = 0,
    onReturn,
    onLoadSample,
    onSync,
}: ChestProps) {
    const es = language === "es";
    const paste = useRef<HTMLTextAreaElement>(null);
    const [detail, setDetail] = useState<string>();
    const { raw, replace, pastePage, pages, warning } = useChestPages(chest.raw, es, chest.pages);
    const [tolerance, setTolerance] = useState(chest.tolerance ?? 120);
    const [selection, setSelection] = useState<WindowSelection>({ kind: "auto" });
    const [showCustomRange, setShowCustomRange] = useState(false);
    const [customStart, setCustomStart] = useState("");
    const [customEnd, setCustomEnd] = useState("");
    const [reviewTab, setReviewTab] = useState<ReviewTab>("all");

    const [playerQuery, setPlayerQuery] = useState("");
    const t = TEXT[language];
    const activity = selectedActivity ?? chest.activity;
    const [deaths, setDeaths] = useState(chest.deaths);
    const prevDeathsRef = useRef(deaths);
    const [notice, setNotice] = useState("");
    const [lastResult, setResult] = useState<{
        selection: WindowSelection;
        report?: AuditReport;
        parsed?: ChestParseResult;
        detectedWindows: ChestDetectedWindow[];
        activeWindowId: string | null;
        message?: string;
        start?: string;
        end?: string;
    }>();
    const [catalog, setCatalog] = useState<Record<string, string>>({});
    const catalogRequestedRef = useRef<Set<string>>(new Set());
    const sharing = useRef(false);
    const sharingPlayer = useRef(detail);
    sharingPlayer.current = detail;

    // Keep the window picker available during parsing, never sync the old report.
    const result = lastResult?.selection === selection ? lastResult : undefined;
    const report = result?.report;
    const detectedWindows = lastResult?.detectedWindows ?? [];
    const activeWindowId = selection.kind === "window" ? selection.id : (result?.activeWindowId ?? null);
    const hasLog = !!raw.trim();

    const sessionEndMs = useMemo(() => {
        let latest = 0;
        for (const event of chest.feed) {
            if (event.picked_at_ms > latest) latest = event.picked_at_ms;
        }
        for (const member of chest.members) {
            for (const item of member.looted_items) {
                const timestamp = Date.parse(item.timestamp_utc);
                if (timestamp > latest) latest = timestamp;
            }
        }
        return latest || null;
    }, [chest.feed, chest.members]);
    const staleLog = !chest.sample && result && chestLogIsStale(result.detectedWindows, sessionEndMs);
    const showPageHint =
        (result?.parsed?.time_filter?.total_entries ?? result?.parsed?.entries.length ?? 0) >= 90 &&
        !!report?.counts_by_status.missing;

    const invalidCustomRange =
        selection.kind === "custom" && (!isValidUtcRangeInput(selection.start) || !isValidUtcRangeInput(selection.end));

    const fullPeriod = selection.kind === "all";
    const members = useMemo(() => {
        if (fullPeriod || selection.kind === "auto" || !result?.start || !chest.feed.length) return chest.members;
        const startMs = Date.parse(result.start.replace(" ", "T") + "Z");
        if (!Number.isFinite(startMs)) return chest.members;
        // Allow a small pre-deposit buffer because players loot items before walking to the chest.
        return pickupsSince(chest.members, chest.feed, startMs - 90 * 60_000);
    }, [chest, fullPeriod, selection.kind, result?.start]);

    const totals = useMemo(() => lootOverview(members, fullPeriod), [members, fullPeriod]);

    const bound = useMemo(() => report?.nontradable_by_player ?? personalLoot(members), [report, members]);

    const title = activityLabel(activity, language);

    const activeWindowBadge = useMemo(() => {
        if (selection.kind === "all") {
            return es ? "Todo el registro" : "Full log";
        }
        const matched = activeWindowId ? detectedWindows.find(w => w.id === activeWindowId) : null;
        if (matched) {
            const { dateLabel, timeRange } = formatWindowClockRange(matched.start_utc, matched.end_utc, language);
            return `${dateLabel} · ${timeRange} UTC`;
        }
        if (result?.start && result?.end) {
            const { dateLabel, timeRange } = formatWindowClockRange(result.start, result.end, language);
            return `${dateLabel} · ${timeRange} UTC`;
        }
        if (result?.start) {
            return (es ? "Desde " : "Since ") + result.start + " UTC";
        }
        return null;
    }, [selection.kind, activeWindowId, detectedWindows, result?.start, result?.end, es, language]);

    const context = [chest.sample ? (chest.officer ? t.ctaSample : t.roamingSample) : "", title, activeWindowBadge]
        .filter(Boolean)
        .join(" · ");

    useEffect(() => {
        if (!active || chest.sample) return;
        paste.current?.focus({ preventScroll: true });
        paste.current?.select();
    }, [active, chest.sample]);

    function updateLog(text: string, append = false) {
        if (!append) replace(text);
        setReviewTab("all");
        if (!append || selection.kind === "window") {
            setSelection({ kind: "auto" });
            setShowCustomRange(false);
        }
        setResult(undefined);
        if (!text.trim()) onSync([], personalLoot(chest.members));
    }

    useEffect(() => {
        if (!active || detail || chest.sample) return;
        function onPaste(event: ClipboardEvent) {
            if (
                event.target instanceof HTMLInputElement ||
                (event.target instanceof HTMLTextAreaElement && event.target !== paste.current)
            )
                return;
            const text = event.clipboardData?.getData("text/plain");
            if (!text?.trim()) return;
            event.preventDefault();
            void pastePage(text).then(next => {
                if (next) updateLog(next, true);
            });
        }
        window.addEventListener("paste", onPaste);
        return () => window.removeEventListener("paste", onPaste);
    }, [active, raw, detail, chest.sample, selection, pastePage]);

    useEffect(() => {
        // Finish a pasted log even if the player immediately returns to the split.
        if (invalidCustomRange || !hasLog) return;
        let cancelled = false;

        async function check() {
            let parsed: ChestParseResult;
            let chosenWindowId: string | null = null;

            if (selection.kind === "auto") {
                const full = await api.parseChestLog(raw, { mode: "all" });
                if (cancelled) return;
                const windows = full.detected_windows ?? [];
                const picked = pickAutoDetectedWindow(
                    windows,
                    full.recommended_window_id,
                    chest.filter.first,
                    sessionEndMs,
                );
                if (picked && windows.length > 1 && pages <= 1) {
                    chosenWindowId = picked.id;
                    parsed = await api.parseChestLog(raw, {
                        mode: "range_utc",
                        start: picked.start_utc,
                        end: picked.end_utc,
                    });
                    if (cancelled) return;
                } else {
                    chosenWindowId = windows.length === 1 ? picked?.id ?? null : null;
                    parsed = full;
                }
            } else if (selection.kind === "all") {
                parsed = await api.parseChestLog(raw, { mode: "all" });
                if (cancelled) return;
            } else if (selection.kind === "window") {
                chosenWindowId = selection.id;
                parsed = await api.parseChestLog(raw, {
                    mode: "range_utc",
                    start: selection.start,
                    end: selection.end,
                });
                if (cancelled) return;
            } else {
                parsed = await api.parseChestLog(raw, {
                    mode: "range_utc",
                    start: selection.start.trim() || null,
                    end: selection.end.trim() || null,
                });
                if (cancelled) return;
            }

            const windows = parsed.detected_windows ?? [];
            if (!parsed.entries.length) {
                setResult({
                    selection,
                    parsed,
                    detectedWindows: windows,
                    activeWindowId: chosenWindowId,
                    start: parsed.time_filter?.window_start_utc ?? undefined,
                    end: parsed.time_filter?.window_end_utc ?? undefined,
                    message: es ? "No hay movimientos válidos en esta ventana." : "No valid movements in this window.",
                });
                return;
            }

            const startStamp = parsed.time_filter?.window_start_utc;
            const startMs = startStamp ? Date.parse(startStamp.replace(" ", "T") + "Z") : NaN;
            const scopedMembers =
                (selection.kind === "all" || selection.kind === "auto") || !Number.isFinite(startMs) || !chest.feed.length
                    ? chest.members
                    : pickupsSince(chest.members, chest.feed, startMs - 90 * 60_000);

            const nextReport = await reviewPartyChest(
                parsed,
                {
                    ...chest,
                    members: scopedMembers,
                    deaths,
                    resolutions: chest.resolutions,
                },
                language, tolerance,
            );
            if (cancelled) return;

            setResult({
                selection,
                report: nextReport,
                parsed,
                detectedWindows: windows,
                activeWindowId: chosenWindowId,
                start: parsed.time_filter?.window_start_utc ?? undefined,
                end: parsed.time_filter?.window_end_utc ?? undefined,
                message:
                    parsed.warnings.length || parsed.time_filter?.undated_entries
                        ? es
                            ? "Algunas líneas no se pudieron fechar o comprobar."
                            : "Some entries could not be dated or verified."
                        : undefined,
            });
        }

        const deathsChanged = prevDeathsRef.current !== deaths;
        prevDeathsRef.current = deaths;
        const timer = setTimeout(
            () =>
                check().catch(() => {
                    if (!cancelled)
                        setResult({
                            selection,
                            detectedWindows: [],
                            activeWindowId: null,
                            message: es ? "No se pudo completar la revisión." : "Could not complete the review.",
                        });
                }),
            deathsChanged ? 0 : 120,
        );
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [hasLog, raw, pages, selection, invalidCustomRange, chest, sessionEndMs, deaths, language, es, tolerance]);

    function handleMarkLoss(item: AuditItemRecord) {
        setNotice("");
        setDeaths(prev => addCombatLoss(prev, item));
    }

    function handleUndoLoss(item: AuditItemRecord) {
        setNotice(t.chestLostRestored);
        setDeaths(prev => removeCombatLoss(prev, item));
    }

    // Both the tab button and the footer return to the same synchronized draft.
    useEffect(() => {
        if (report) onSync(auditPendingReturns(report, chest.members), bound);
        else if (hasLog) onSync([], bound);
    }, [report, hasLog, chest.members, bound, onSync]);

    const players = useMemo(() => (report ? reviewPlayers(report) : []), [report]);
    const missingPlayers = useMemo(() => auditRows(players, true), [players]);
    const delivered = useMemo(() => auditRows(players, "delivered"), [players]);
    const filteredRoster = reviewTab === "missing" ? missingPlayers : reviewTab === "delivered" ? delivered : players;
    const visiblePlayers = useMemo(() => {
        const source = filteredRoster;
        const q = auditKey(playerQuery);
        if (!q) return source;
        return source.filter(p => p.key.includes(q));
    }, [filteredRoster, playerQuery]);

    // Resolve real Albion icons for item-first player cards & opened detail drawer.
    useEffect(() => {
        if (!active || !report) return;
        let cancelled = false;

        const needed = new Set<string>();
        const detailItems = detail
            ? [
                  ...report.items.filter(i => !i.item_id && auditKey(i.player_name) === detail),
                  ...report.suspicious_withdrawals.filter(w => !w.item_id && auditKey(w.player_name) === detail),
              ]
            : [];
        for (const entry of detailItems) {
            if (!catalogRequestedRef.current.has(entry.item_name)) {
                needed.add(entry.item_name);
            }
        }

        // Prioritize visible cards (first 6 items per card, up to 72 unique names per pass).
        for (const p of visiblePlayers.slice(0, 48)) {
            let seenForCard = 0;
            for (const item of p.items) {
                if (seenForCard >= 6) break;
                seenForCard += 1;
                if (!item.item_id && !catalogRequestedRef.current.has(item.item_name)) {
                    needed.add(item.item_name);
                }
            }
            for (const w of p.withdrawals) {
                if (seenForCard >= 6) break;
                seenForCard += 1;
                if (!w.item_id && !catalogRequestedRef.current.has(w.item_name)) {
                    needed.add(w.item_name);
                }
            }
            if (needed.size >= 72) break;
        }

        const names = Array.from(needed);
        if (!names.length) return;

        async function resolve() {
            for (let i = 0; i < names.length && !cancelled; i += 8) {
                const pairs = await Promise.all(
                    names.slice(i, i + 8).map(async name => {
                        const hits = await api.searchMarketCatalog(name, null, 6).catch(() => []);
                        const target = normalizeCatalogMatch(name);
                        const hit = hits.find(
                            item =>
                                normalizeCatalogMatch(item.name_es) === target ||
                                normalizeCatalogMatch(item.name_en) === target,
                        );
                        return [name, hit?.item_id ?? ""] as const;
                    }),
                );
                if (!cancelled) {
                    pairs.forEach(([name]) => catalogRequestedRef.current.add(name));
                    setCatalog(prev => ({ ...prev, ...Object.fromEntries(pairs) }));
                }
            }
        }
        void resolve();
        return () => {
            cancelled = true;
        };
    }, [active, report, detail, visiblePlayers]);

    const selected = players.find(p => p.key === detail);

    const [exportingAudit, setExportingAudit] = useState(false);
    const [savedAudit, setSavedAudit] = useState<{ report: AuditReport; tab: ReviewTab; folder: string }>();
    const savedFolder = savedAudit?.report === report && savedAudit?.tab === reviewTab ? savedAudit.folder : undefined;
    useEffect(() => {
        if (!savedAudit) return;
        const timer = setTimeout(() => setSavedAudit(undefined), 3000);
        return () => clearTimeout(timer);
    }, [savedAudit]);
    const latestReport = useRef(report);
    latestReport.current = report;
    async function exportSheet() {
        if (sharing.current || !report || savedFolder) return;
        sharing.current = true;
        setNotice("");
        setExportingAudit(true);
        try {
            const stamp = new Date().toISOString().slice(0, 16).replace("T", " · ") + " UTC";
            const sheet = auditReceiptSpec(
                report,
                activity,
                language,
                title,
                chest.guildName,
                objectives,
                stamp,
                reviewTab === "delivered" ? "delivered" : reviewTab === "missing",
            );
            const folder = await downloadAuditPng(sheet, activity);
            if (latestReport.current === report) setSavedAudit({ report, folder, tab: reviewTab });
        } catch {
            if (latestReport.current === report) setNotice(t.officerAuditError);
        } finally {
            sharing.current = false;
            setExportingAudit(false);
        }
    }

    async function share(card: AuditCardData, png: boolean): Promise<string | boolean> {
        if (sharing.current) return false;
        sharing.current = true;
        try {
            const ok = await (png ? downloadAuditCard(card) : copyAuditCard(card));
            if (!ok) throw new Error();
            if (sharingPlayer.current !== detail) return ok;
            setNotice(
                exportFolderNotice(ok, es) ||
                    (png ? (es ? "Tarjeta descargada" : "Card downloaded") : es ? "Aviso copiado" : "Copied"),
            );
            return ok;
        } catch {
            if (sharingPlayer.current === detail)
                setNotice(es ? "No se pudo exportar la tarjeta." : "Could not export the card.");
            return false;
        } finally {
            sharing.current = false;
        }
    }

    function handleSelectWindow(win: ChestDetectedWindow) {
        setShowCustomRange(false);
        setSelection({
            kind: "window",
            id: win.id,
            start: win.start_utc,
            end: win.end_utc,
        });
    }

    function handleSelectAll() {
        setShowCustomRange(false);
        setSelection({ kind: "all" });
    }

    function handleToggleCustomRange() {
        if (!showCustomRange) {
            const activeWin = activeWindowId ? detectedWindows.find(w => w.id === activeWindowId) : null;
            const startSeed = activeWin ? activeWin.start_utc.slice(11, 16) : (result?.start?.slice(11, 16) ?? "");
            const endSeed = activeWin ? activeWin.end_utc.slice(11, 16) : (result?.end?.slice(11, 16) ?? "");
            setCustomStart(startSeed);
            setCustomEnd(endSeed);
            setShowCustomRange(true);
        } else {
            setShowCustomRange(false);
        }
    }

    function applyCustomRange(nextStart: string, nextEnd: string) {
        setCustomStart(nextStart);
        setCustomEnd(nextEnd);
        if (!nextStart.trim() && !nextEnd.trim()) {
            setSelection({ kind: "all" });
        } else {
            setSelection({ kind: "custom", start: nextStart, end: nextEnd });
        }
    }

    const tf = result?.parsed?.time_filter;
    const filteredCaption = useMemo(() => {
        if (!tf || !hasLog) return null;
        if (tf.discarded_entries > 0) {
            return es
                ? `${tf.discarded_entries} ${tf.discarded_entries === 1 ? "movimiento fuera de ventana excluido" : "movimientos fuera de ventana excluidos"} · ${tf.kept_entries} en revisión`
                : `${tf.discarded_entries} out-of-window ${tf.discarded_entries === 1 ? "row" : "rows"} filtered out · ${tf.kept_entries} in review`;
        }
        return es
            ? `${tf.kept_entries} ${tf.kept_entries === 1 ? "movimiento en revisión" : "movimientos en revisión"}`
            : `${tf.kept_entries} ${tf.kept_entries === 1 ? "row" : "rows"} in review`;
    }, [tf, hasLog, es]);

    const windowDropdownValue = useMemo(() => {
        if (selection.kind === "all") return "__all__";
        if (selection.kind === "custom") return "__custom__";
        if (selection.kind === "window") return selection.id;
        return activeWindowId ?? "__all__";
    }, [selection, activeWindowId]);

    const windowDropdownOptions = useMemo(() => {
        const t = TEXT[language];
        const prefix = `${t.chestWindowPrefix}: `;
        const opts = detectedWindows.map(win => ({
            value: win.id,
            label: `${prefix}${formatDetectedWindowLabel(win, language)}`,
        }));
        opts.push({
            value: "__all__",
            label: `${prefix}${t.chestFullLog}`,
        });
        if (selection.kind === "custom") {
            const rangeText =
                [selection.start.trim(), selection.end.trim()].filter(Boolean).join("–") || t.chestCustomRange;
            opts.push({
                value: "__custom__",
                label: `${prefix}${rangeText} UTC`,
            });
        }
        return opts;
    }, [detectedWindows, language, selection]);

    function handleWindowDropdownChange(val: string) {
        if (val === "__all__") {
            handleSelectAll();
            return;
        }
        if (val === "__custom__") return;
        const match = detectedWindows.find(w => w.id === val);
        if (match) handleSelectWindow(match);
    }

    const empty =
        "flex flex-1 flex-col items-center justify-center gap-3 2xl:gap-4 text-center text-[13.5px] text-zinc-200";

    return (
        <div
            hidden={!active}
            id="studio-panel-1"
            role="tabpanel"
            aria-labelledby="studio-tab-1"
            className="grid min-h-0 flex-1 grid-cols-[minmax(0,38fr)_minmax(0,62fr)] grid-rows-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 pt-4 tabular-nums"
        >
            <p role="status" className="col-span-2 text-[13px] leading-relaxed text-zinc-300">
                {staleLog ? (
                    <span className="border-l-2 border-sapphire pl-2 text-ice">{t.chestLogStale}</span>
                ) : (
                    t.chestGuide
                )}
            </p>
            <section className="loot-surface flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto rounded-2xl p-5 2xl:p-6 [&>*]:shrink-0">
                <dl className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2 border-b border-white/10 pb-4 text-xs text-zinc-300">
                    {(
                        [
                            [t.chestCaptured, totals.quantity],
                            [t.auditDeposited, report && players.reduce((sum, p) => sum + p.deposited, 0)],
                            [
                                t.auditPending,
                                report && missingPlayers.reduce((sum, p) => sum + p.missing + p.pendingWithdrawals, 0),
                            ],
                        ] as const
                    ).map(([label, amount]) => (
                        <div key={label}>
                            <dt>{label}</dt>
                            <dd className="font-display mt-1 text-lg font-semibold text-white">
                                {amount == null ? "—" : formatSilver(amount, language) + (es ? " uds." : " units")}
                            </dd>
                        </div>
                    ))}
                    <div className={totals.unpriced ? "text-sapphire" : "text-zinc-400"}>
                        <dt className="sr-only">{t.officerUnknownValue}</dt>
                        <dd>
                            {formatSilver(totals.unpriced, language)} {t.chestUnpriced}
                        </dd>
                    </div>
                </dl>
                <div className="flex min-w-0 grow flex-col gap-2.5 text-xs font-medium text-zinc-200 [&>*]:shrink-0">
                    <div className="flex items-center justify-between gap-2">
                        <label htmlFor="chest-log-textarea">{t.chestLogLabel}</label>
                        {hasLog && !chest.sample && (
                            <button
                                type="button"
                                onClick={() => updateLog("")}
                                className="text-[11.5px] font-medium text-zinc-300 hover:text-white"
                            >
                                {es ? "Limpiar registro" : "Clear log"}
                            </button>
                        )}
                    </div>
                    {!chest.sample && (
                        <span>
                            {es ? "Páginas pegadas: " : "Pages pasted: "}
                            {pages}
                        </span>
                    )}
                    <label className="flex items-center gap-2 text-xs">
                        {es ? "Tolerancia" : "Tolerance"}
                        <select className="rounded bg-zinc-900 p-1" value={tolerance}
                            onChange={event => setTolerance(Number(event.target.value))}>
                            <option value={60}>±1 min</option>
                            <option value={90}>±90 s</option>
                            <option value={120}>±2 min</option>
                        </select>
                    </label>
                    {report && <span>{es ? "Entregado / esperado" : "Delivered / expected"} · {deliveryLabel(report.items, es)}</span>}
                    {report?.matched && <span>
                        {es ? "En ventana" : "In window"} · {report.matched.temporal}
                        {" · "}Residual · {report.matched.residual}
                    </span>}
                    {warning && <span role="alert">{warning}</span>}
                    <textarea
                        id="chest-log-textarea"
                        ref={paste}
                        readOnly={chest.sample}
                        spellCheck={false}
                        value={raw}
                        aria-label={t.chestLogLabel}
                        aria-describedby={showPageHint ? "chest-page-hint" : undefined}
                        rows={5}
                        className="wl-input block min-h-32 w-full grow resize-none overflow-y-auto rounded-lg p-2.5 text-xs leading-relaxed"
                        placeholder={t.chestLogPaste}
                        onChange={e => updateLog(e.target.value)}
                    />
                </div>
                {showPageHint && (
                    <p id="chest-page-hint" className="shrink-0 text-xs leading-relaxed text-zinc-300">
                        {es
                            ? "Pega cada página del cofre con Ctrl+V para acumular los depósitos."
                            : "Paste each chest page with Ctrl+V to accumulate deposits."}
                    </p>
                )}

                {/* Single Sleek Inline Window Dropdown + Subtle Expandable Time Adjust */}
                {hasLog && (detectedWindows.length > 0 || showCustomRange) && (
                    <div className="space-y-2.5 border-t border-white/[0.08] pt-3.5">
                        <div className="flex items-center gap-2">
                            <GlassSelect<string>
                                label={TEXT[language].chestWindowPrefix}
                                value={windowDropdownValue}
                                onChange={handleWindowDropdownChange}
                                className="min-h-9 min-w-0 flex-1 text-[12.5px]"
                                options={windowDropdownOptions}
                            />
                            <button
                                type="button"
                                aria-expanded={showCustomRange}
                                onClick={handleToggleCustomRange}
                                className={`endurance-press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors ${
                                    showCustomRange || selection.kind === "custom"
                                        ? "bg-white/[0.12] text-white"
                                        : "text-zinc-300 hover:bg-white/[0.07] hover:text-white"
                                }`}
                            >
                                <SlidersHorizontal size={13} />
                                <span>{TEXT[language].chestAdjustTime}</span>
                            </button>
                        </div>

                        {showCustomRange && (
                            <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                                <label className="flex flex-col gap-1 text-[11.5px] text-zinc-300">
                                    <span>{es ? "Desde (UTC)" : "From (UTC)"}</span>
                                    <input
                                        type="text"
                                        value={customStart}
                                        placeholder="05:46"
                                        aria-label={es ? "Desde UTC" : "From UTC"}
                                        onChange={e => applyCustomRange(e.target.value, customEnd)}
                                        className="wl-input h-8.5 rounded-lg px-2.5 text-xs tabular-nums"
                                    />
                                </label>
                                <label className="flex flex-col gap-1 text-[11.5px] text-zinc-300">
                                    <span>{es ? "Hasta (UTC)" : "To (UTC)"}</span>
                                    <input
                                        type="text"
                                        value={customEnd}
                                        placeholder="05:48"
                                        aria-label={es ? "Hasta UTC" : "To UTC"}
                                        onChange={e => applyCustomRange(customStart, e.target.value)}
                                        className="wl-input h-8.5 rounded-lg px-2.5 text-xs tabular-nums"
                                    />
                                </label>
                            </div>
                        )}

                        {filteredCaption && (
                            <p className="text-[11.5px] text-zinc-300/90 tabular-nums">{filteredCaption}</p>
                        )}
                    </div>
                )}

                {onLoadSample && !hasLog && !chest.sample && !totals.quantity && (
                    <button
                        type="button"
                        onClick={onLoadSample}
                        className="self-start text-xs font-medium text-zinc-200 underline underline-offset-4 hover:text-white"
                    >
                        {t.roamingSample}
                    </button>
                )}
            </section>

            {/* RIGHT PANE: Framable Single-Surface Player Review */}
            <section className="loot-surface flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto rounded-2xl p-5 2xl:p-6">
                <header className="flex shrink-0 flex-wrap items-baseline justify-between gap-2.5 border-b border-white/[0.08] pb-3.5">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <h2 className="font-display text-[18px] font-semibold tracking-tight text-white">
                            {t.auditChestTitle}
                        </h2>
                        {activeWindowBadge && (
                            <span className="text-[12.5px] font-medium text-zinc-300">· {activeWindowBadge}</span>
                        )}
                    </div>
                    {report && players.length > 0 && (
                        <button
                            type="button"
                            className="endurance-press flex items-center gap-1.5 py-1 text-xs text-zinc-300 hover:text-white disabled:opacity-50"
                            aria-live="polite"
                            disabled={!isTauriRuntime() || exportingAudit || !!savedFolder || !filteredRoster.length}
                            title={
                                !isTauriRuntime()
                                    ? es
                                        ? "Disponible en la app de escritorio"
                                        : "Available in the desktop app"
                                    : undefined
                            }
                            onClick={() => void exportSheet()}
                        >
                            {savedFolder ? (
                                <>
                                    {t.auditSaved}
                                    <Check size={15} />
                                </>
                            ) : (
                                <>
                                    <Download size={15} />
                                    {exportingAudit ? t.auditGenerating : t.officerAuditPng}
                                </>
                            )}
                        </button>
                    )}
                </header>
                <dl className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-2 border-b border-white/10 pb-3 text-xs text-zinc-300">
                    <div className="mr-auto">
                        <dt>{t.pendingSilver}</dt>
                        <dd className="font-display mt-1 text-[clamp(28px,2.4vw,38px)] leading-tight font-bold text-ice">
                            {report
                                ? formatSilver(
                                      missingPlayers.reduce((sum, row) => sum + row.missingSilver, 0),
                                      language,
                                  )
                                : "—"}
                        </dd>
                    </div>
                    {bound.length > 0 && (
                        <div>
                            <dt>{t.auditBagCount}</dt>
                            <dd className="font-display mt-1 text-lg font-semibold text-white">
                                {formatSilver(
                                    bound.reduce((sum, p) => sum + p.bags, 0),
                                    language,
                                )}
                            </dd>
                        </div>
                    )}
                </dl>

                {/* Segmented Tabs + Instant Player Search */}
                {hasLog && players.length > 0 && (
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
                        <div
                            role="group"
                            aria-label={es ? "Estado de jugadores" : "Player audit status"}
                            className="flex flex-wrap items-center gap-x-4 text-[13px]"
                        >
                            {(
                                [
                                    ["all", t.auditAll + " · " + players.length],
                                    ["missing", t.pendingOnly + " · " + missingPlayers.length],
                                    ["delivered", (es ? "Entregados" : "Delivered") + " · " + delivered.length],
                                ] as const
                            ).map(([tabId, label]) => (
                                <button
                                    key={tabId}
                                    type="button"
                                    aria-pressed={reviewTab === tabId}
                                    onClick={() => setReviewTab(tabId)}
                                    className="border-b border-transparent py-2 font-medium text-zinc-400 hover:text-white aria-pressed:border-sapphire aria-pressed:text-sapphire"
                                >
                                    {label}
                                </button>
                            ))}
                        </div>

                        <div className="relative min-w-[170px] flex-1 max-w-[250px]">
                            <Search
                                size={13.5}
                                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-zinc-400"
                            />
                            <input
                                type="text"
                                value={playerQuery}
                                onChange={e => setPlayerQuery(e.target.value)}
                                aria-label={es ? "Buscar jugador" : "Search player"}
                                placeholder={es ? "Buscar jugador…" : "Search player…"}
                                className="wl-input h-9 w-full rounded-full pr-7 pl-8.5 text-xs"
                            />
                            {playerQuery && (
                                <button
                                    type="button"
                                    aria-label={es ? "Limpiar búsqueda" : "Clear search"}
                                    onClick={() => setPlayerQuery("")}
                                    className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-400 hover:text-white"
                                >
                                    <X size={13} />
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {invalidCustomRange ? (
                    <p role="status" className={empty}>
                        {es
                            ? "Indica un rango UTC válido (HH:MM o YYYY-MM-DD HH:MM)."
                            : "Enter a valid UTC range (HH:MM or YYYY-MM-DD HH:MM)."}
                    </p>
                ) : !hasLog ? (
                    <div className={empty}>
                        <ClipboardList size={28} strokeWidth={1.4} className="text-zinc-300" />
                        <h3 className="font-display text-xl font-semibold text-white">
                            {es ? "Esperando el registro" : "Waiting for the log"}
                        </h3>
                        <p className="max-w-80 leading-relaxed text-zinc-300">
                            {es
                                ? "Pega el registro del cofre de Albion con Ctrl+V. Endurance detectará automáticamente la ventana de depósitos del contenido."
                                : "Paste the Albion chest log with Ctrl+V. Endurance automatically isolates the content deposit window."}
                        </p>
                    </div>
                ) : (
                    <div className="min-h-24 flex-1 overflow-y-auto overscroll-contain pr-1">
                        {(!result || result.message) && (
                            <p role="status" className="mb-3 text-xs text-slate-200">
                                {result?.message ?? (es ? "Comprobando…" : "Checking…")}
                            </p>
                        )}

                        {active && report && visiblePlayers.length === 0 ? (
                            <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-2.5 text-center text-[13px] text-zinc-300">
                                {playerQuery.trim() ? (
                                    <p>
                                        {es
                                            ? `Sin resultados para "${playerQuery.trim()}".`
                                            : `No players matching "${playerQuery.trim()}".`}
                                    </p>
                                ) : reviewTab === "missing" ? (
                                    <>
                                        <p className="font-display text-base font-semibold text-white">
                                            {es ? "Todos los depósitos están al día" : "All deposits accounted for"}
                                        </p>
                                        {delivered.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setReviewTab("delivered");
                                                }}
                                                className="wl-btn-secondary rounded-lg px-3.5 py-1.5 text-xs"
                                            >
                                                {es
                                                    ? `Ver ${delivered.length} entregados`
                                                    : `View ${delivered.length} delivered`}
                                            </button>
                                        )}
                                    </>
                                ) : (
                                    <p>
                                        {es
                                            ? "Aún no hay jugadores completamente entregados."
                                            : "No fully delivered players yet."}
                                    </p>
                                )}
                            </div>
                        ) : (
                            <ul className="divide-y divide-white/[0.06] pb-2">
                                {active &&
                                    visiblePlayers.map(row => {
                                        const isAlert = row.status === 0;
                                        const isLoss = row.status === 1;
                                        const isClearing = row.status === 3;
                                        const lostItems = row.items.filter(item => item.quantity_lost_on_death > 0);
                                        const { visible: thumbs, overflow } = buildCardThumbnails(
                                            row,
                                            catalog,
                                            language,
                                        );
                                        const silver = isAlert ? -row.missingSilver : row.depositedSilver;
                                        const silverLabel = isAlert ? t.pendingSilver : t.depositedSilver;
                                        const amount =
                                            !silver && (isAlert || row.deposited)
                                                ? t.officerUnknownValue
                                                : formatSilver(silver, language);
                                        const actionLabel = isAlert
                                            ? es
                                                ? "Ver faltantes"
                                                : "View missing"
                                            : es
                                              ? "Ver detalle"
                                              : "View details";

                                        return (
                                            <li
                                                key={row.key}
                                                className="wl-defer py-1 first:pt-0 [contain-intrinsic-block-size:auto_124px]"
                                            >
                                                <div className="rounded-xl hover:bg-white/[0.04]">
                                                    <button
                                                        type="button"
                                                        aria-label={`${actionLabel} · ${row.name} · ${silverLabel} · ${amount}`}
                                                        aria-haspopup="dialog"
                                                        onClick={() => {
                                                            setNotice("");
                                                            setDetail(row.key);
                                                        }}
                                                        className="endurance-sunlight-hover group relative flex w-full flex-col gap-3 rounded-xl px-3.5 py-3.5 pl-4.5 text-left focus-visible:bg-white/[0.06]"
                                                    >
                                                        <div className="flex items-center justify-between gap-3">
                                                            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                                                                <strong
                                                                    className="font-display truncate text-[16px] font-semibold tracking-tight text-white"
                                                                    title={row.name}
                                                                >
                                                                    {row.name}
                                                                </strong>

                                                                <span className="text-xs">{deliveryLabel(row.items, es)}</span>
                                                                {isAlert ? (
                                                                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] font-medium tabular-nums">
                                                                        {row.missing > 0 && (
                                                                            <span className="font-semibold text-crimson">
                                                                                {es ? "Faltan" : "Missing"}{" "}
                                                                                {row.missing}
                                                                            </span>
                                                                        )}
                                                                        {row.missing > 0 && row.withdrawn > 0 && (
                                                                            <span aria-hidden className="text-zinc-500">
                                                                                ·
                                                                            </span>
                                                                        )}
                                                                        {row.withdrawn > 0 && (
                                                                            <span className="font-semibold text-crimson">
                                                                                {withdrawalLabel(
                                                                                    row.withdrawn,
                                                                                    language,
                                                                                )}
                                                                            </span>
                                                                        )}
                                                                    </span>
                                                                ) : isClearing ? (
                                                                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] font-medium text-zinc-300 tabular-nums">
                                                                        <span className="font-semibold text-zinc-100">
                                                                            {TEXT[language].chestClearing}
                                                                        </span>
                                                                        <span aria-hidden className="text-zinc-500">
                                                                            ·
                                                                        </span>
                                                                        <span>−{row.withdrawn}</span>
                                                                        {row.deposited > 0 && (
                                                                            <>
                                                                                <span
                                                                                    aria-hidden
                                                                                    className="text-zinc-500"
                                                                                >
                                                                                    ·
                                                                                </span>
                                                                                <span>+{row.deposited}</span>
                                                                            </>
                                                                        )}
                                                                    </span>
                                                                ) : (
                                                                    <span className="text-[12.5px] font-medium text-zinc-300 tabular-nums">
                                                                        {row.deposited > 0
                                                                            ? `${row.deposited} ${
                                                                                  row.deposited === 1
                                                                                      ? es
                                                                                          ? "ítem depositado"
                                                                                          : "item deposited"
                                                                                      : es
                                                                                        ? "ítems depositados"
                                                                                        : "items deposited"
                                                                              }`
                                                                            : isLoss
                                                                              ? `${t.chestLostCombat} · ${row.lost}`
                                                                              : es
                                                                                ? "Al día"
                                                                                : "Clear"}
                                                                        {isLoss && row.deposited > 0
                                                                            ? ` · ${t.chestLostCombat} (${row.lost})`
                                                                            : ""}
                                                                    </span>
                                                                )}
                                                            </div>

                                                            <div className="ml-auto flex shrink-0 items-center gap-2">
                                                                <strong
                                                                    title={`${silverLabel} · ${amount}`}
                                                                    className={`font-display text-right text-[clamp(24px,2vw,34px)] leading-tight tabular-nums ${isAlert ? "text-crimson" : "text-ice"}`}
                                                                >
                                                                    {silver
                                                                        ? formatCompactSilver(silver, language, true)
                                                                        : amount}
                                                                </strong>
                                                                <ChevronRight
                                                                    size={15}
                                                                    aria-hidden
                                                                    className="text-zinc-400 group-hover:text-white"
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* Larger Official Albion Item Art without Nested Boxes */}
                                                        {thumbs.length > 0 && (
                                                            <div className="flex flex-wrap items-center gap-2.5">
                                                                {thumbs.map(thumb => (
                                                                    <div
                                                                        key={thumb.key}
                                                                        title={thumb.tooltip}
                                                                        className="relative"
                                                                    >
                                                                        <AlbionItemIcon
                                                                            itemId={thumb.iconId}
                                                                            alt={thumb.name}
                                                                            quality={thumb.quality}
                                                                            size={54}
                                                                            className="border-0! bg-transparent!"
                                                                        />
                                                                        <span
                                                                            className={`tabular-nums absolute right-0.5 bottom-0.5 rounded px-1.5 py-0.25 text-[10.5px] leading-tight font-bold ${
                                                                                thumb.isAlert
                                                                                    ? "bg-rose-950/95 text-rose-100 ring-1 ring-rose-400/45"
                                                                                    : "bg-black/80 text-zinc-100"
                                                                            }`}
                                                                        >
                                                                            {thumb.countLabel}
                                                                        </span>
                                                                    </div>
                                                                ))}
                                                                {overflow > 0 && (
                                                                    <span className="font-display inline-flex h-[54px] min-w-[44px] items-center justify-center rounded-lg bg-white/[0.06] px-2 text-[13px] font-semibold text-zinc-200 group-hover:bg-white/[0.10] group-hover:text-white">
                                                                        +{overflow}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        )}
                                                    </button>

                                                    {lostItems.length > 0 && (
                                                        <div className="space-y-1.5 px-4 pb-3">
                                                            {lostItems.map(lostItem => {
                                                                const lostSilver =
                                                                    lostItem.quantity_lost_on_death *
                                                                    (lostItem.estimated_unit_value ?? 0);
                                                                return (
                                                                    <div
                                                                        key={`lost-${lostItem.item_key}`}
                                                                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.10] bg-white/[0.04] px-3 py-2 text-[12.5px]"
                                                                    >
                                                                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                                                                            <span className="inline-flex shrink-0 items-center rounded-md border border-amber-300/30 bg-amber-400/12 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                                                                                {t.chestLostCombat}
                                                                            </span>
                                                                            <span className="truncate font-medium text-zinc-100">
                                                                                {itemName(lostItem)} ×
                                                                                {lostItem.quantity_lost_on_death}
                                                                            </span>
                                                                            {lostSilver > 0 && (
                                                                                <span className="font-display text-xs font-semibold tabular-nums text-ice">
                                                                                    {formatCompactSilver(
                                                                                        lostSilver,
                                                                                        language,
                                                                                    )}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleUndoLoss(lostItem)}
                                                                            className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-zinc-100 hover:text-white"
                                                                        >
                                                                            <RotateCcw size={13} aria-hidden />
                                                                            {t.chestUndo}
                                                                        </button>
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            </li>
                                        );
                                    })}
                            </ul>
                        )}
                    </div>
                )}

                <footer className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-white/[0.08] pt-3.5 text-xs text-zinc-300">
                    <span role="status" className="mr-auto min-w-0 flex-1 basis-32 wrap-anywhere">
                        {savedFolder
                            ? savedFolder === "desktop"
                                ? t.auditDesktop
                                : savedFolder === "home"
                                  ? t.auditHome
                                  : t.auditDownloads
                            : notice || (chest.sample ? t.localSample : t.auditSyncNote)}
                    </span>
                    {deaths.length > chest.deaths.length && (
                        <button
                            type="button"
                            className="shrink-0 hover:text-white"
                            onClick={() => {
                                setResult(undefined);
                                setDeaths(deaths.slice(0, -1));
                            }}
                        >
                            {es ? "Deshacer pérdida" : "Undo loss"}
                        </button>
                    )}
                    <button
                        type="button"
                        className="wl-pearl-action flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5"
                        disabled={hasLog && !report}
                        onClick={onReturn}
                    >
                        <ArrowLeft size={15} />
                        {report && !chest.sample
                            ? es
                                ? "Sincronizar y volver al reparto"
                                : "Sync and return to split"
                            : es
                              ? "Volver al reparto"
                              : "Back to split"}
                    </button>
                </footer>
            </section>

            {active && selected && (
                <ChestPlayerDetails
                    key={selected.key}
                    row={selected}
                    language={language}
                    status={deliveryLabel(selected.items, es) || statuses[selected.status][es ? 0 : 1]}
                    tone={statuses[selected.status][2]}
                    context={context}
                    catalog={catalog}
                    notice={notice}
                    onClose={() => setDetail(undefined)}
                    onShare={(card, png) => share(card, png)}
                    onLoss={handleMarkLoss}
                    onUndoLoss={handleUndoLoss}
                />
            )}
        </div>
    );
});
