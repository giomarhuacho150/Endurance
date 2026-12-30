import { LootList } from "./LootList";
import { exportFolderNotice } from "../lib/tauri";
import { pickupsSince } from "../lib/partyHistory";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  ClipboardList,
  Download,
  PackageOpen,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { activityLabel, formatCompactSilver, formatSilver, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import {
  isUnlockNotification,
  liveLootDisplay,
} from "../lib/albionItems";
import {
  appendChestPage,
  lootOverview,
  resolveAuditIconId,
  reviewPlayers,
  type PlayerReview,
} from "../lib/chestReview";
import { exampleChest } from "../lib/zvzExample";
import { ChestPlayerDetails, itemName } from "./ChestPlayerDetails";
import {
  copyAuditCard,
  downloadAuditCard,
  type AuditCardData,
} from "../lib/auditCard";
import { auditReceiptSpec, type ReceiptMissingPlayer } from "../lib/splitReceipt";
import { downloadAuditPng } from "../lib/receiptPng";
import { ACTIVITIES } from "../lib/presets";
import { boundKind, personalLoot } from "../lib/zvz";
import { PersonalLootTotals } from "./PersonalLootTotals";
import type {
  ActivityProfile,
  AuditReport,
  ChestDetectedWindow,
  ChestParseResult,
  Language,
  PartyLootFeedItem,
  NontradableTotal,
} from "../types/pandora";
import {
  auditPendingReturns,
  formatDetectedWindowLabel,
  formatWindowClockRange,
  isValidUtcRangeInput,
  pickAutoDetectedWindow,
  reviewPartyChest,
  type AuditWindow,
  type PartyAuditSource,
} from "../lib/partyAudit";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { GlassSelect } from "./GlassSelect";
import { SlidingIndicator } from "./TopNav";

export interface SplitChestSnapshot extends PartyAuditSource {
  sample?: boolean;
  officer?: boolean;
  activeParty?: string[];
  guildName?: string;
  initialReview?: boolean;
  objectives?: number;
  raw: string;
  filter: AuditWindow;
  feed: PartyLootFeedItem[];
  activity: ActivityProfile;
}

const activities = [...ACTIVITIES, "custom"] as const;

const statuses = [
  ["Pendiente", "Pending", "#F87171"],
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

type ReviewTab = "missing" | "delivered";

interface CardThumbnail {
  key: string;
  name: string;
  iconId: string;
  enchantment: number;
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
  onActivityChange?: (activity: ActivityProfile) => void;
  onReturn: (pending?: ReceiptMissingPlayer[], bound?: NontradableTotal[]) => void;
}

export const SplitChest = memo(function SplitChest(props: ChestProps) {
  // A local preview has its own form, filter and review state. Switching back
  // restores the real empty form without ever syncing mock names or amounts.
  const [sample, setSample] = useState<SplitChestSnapshot>();
  return (
    <ChestPanel
      key={sample ? "example" : "original"}
      {...props}
      chest={sample ?? props.chest}
      selectedActivity={sample ? sample.activity : props.selectedActivity}
      objectives={sample ? 0 : props.objectives}
      onActivityChange={sample ? undefined : props.onActivityChange}
      onLoadSample={() => setSample(exampleChest(props.language))}
      onClearSample={sample ? () => setSample(undefined) : undefined}
      onReturn={
        sample
          ? () => {
              setSample(undefined);
              props.onReturn();
            }
          : props.onReturn
      }
    />
  );
});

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
    const iconId = resolveAuditIconId(
      item.item_id,
      item.item_name,
      item.enchantment,
      catalog,
    );
    const label = itemName(item);
    const isClearing = Boolean(item.clearing_sweep);
    thumbs.push({
      key: `miss-${item.item_key}`,
      name: label,
      iconId,
      enchantment: item.enchantment,
      quality: item.quality || 1,
      countLabel: `−${item.quantity_missing}`,
      isAlert: !isClearing,
      tooltip: isClearing
        ? `${label} · ${clearingLabel} ×${item.quantity_missing}`
        : `${label} · ${es ? "Falta" : "Missing"} ×${item.quantity_missing}`,
    });
  }

  for (const w of row.withdrawals) {
    const iconId = resolveAuditIconId(
      w.item_id,
      w.item_name,
      w.enchantment,
      catalog,
    );
    const label = itemName(w);
    const isClearing = Boolean(w.clearing_sweep);
    thumbs.push({
      key: `wd-${w.item_name}-${w.enchantment}-${w.quality ?? 0}-${w.timestamp}`,
      name: label,
      iconId,
      enchantment: w.enchantment,
      quality: w.quality || 1,
      countLabel: `−${w.net_withdrawn}`,
      isAlert: !isClearing,
      tooltip: isClearing
        ? `${label} · ${clearingLabel} ×${w.net_withdrawn}`
        : `${label} · ${es ? "Retiro neto" : "Net withdrawal"} ×${w.net_withdrawn}`,
    });
  }

  for (const item of row.items) {
    if (item.quantity_missing > 0) continue;
    const qty =
      item.quantity_deposited ||
      item.quantity_resolved ||
      item.quantity_lost_on_death ||
      item.quantity_looted;
    if (qty <= 0) continue;
    const iconId = resolveAuditIconId(
      item.item_id,
      item.item_name,
      item.enchantment,
      catalog,
    );
    const label = itemName(item);
    const statusText = item.quantity_deposited
      ? es
        ? "Depositado"
        : "Deposited"
      : item.quantity_lost_on_death
        ? es
          ? "Perdido al morir"
          : "Lost on death"
        : es
          ? "Devuelto"
          : "Returned";
    thumbs.push({
      key: `ok-${item.item_key}`,
      name: label,
      iconId,
      enchantment: item.enchantment,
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

function ChestPanel({
  active,
  chest,
  language,
  selectedActivity,
  objectives = 0,
  onActivityChange,
  onReturn,
  onLoadSample,
  onClearSample,
}: ChestProps & {
  onLoadSample: () => void;
  onClearSample?: () => void;
}) {
  const es = language === "es";
  const paste = useRef<HTMLTextAreaElement>(null);
  const [detail, setDetail] = useState<string>();
  const [raw, setRaw] = useState(chest.raw);
  const [appending, setAppending] = useState(false);
  const [selection, setSelection] = useState<WindowSelection>({ kind: "auto" });
  const [showCustomRange, setShowCustomRange] = useState(false);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [reviewTab, setReviewTab] = useState<ReviewTab>("missing");
  const userChoseTabRef = useRef(false);
  const [playerQuery, setPlayerQuery] = useState("");
  const t = TEXT[language];
  const [activity, setActivity] = useState<ActivityProfile | "custom">(
    selectedActivity ?? chest.activity,
  );
  useEffect(() => {
    if (selectedActivity) setActivity(selectedActivity);
  }, [selectedActivity]);
  const [custom, setCustom] = useState("");
  const [deaths, setDeaths] = useState(chest.deaths);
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
  const activeWindowId = selection.kind === "window" ? selection.id : result?.activeWindowId ?? null;
  const hasLog = !!raw.trim();

  const sessionEndMs = useMemo(() => {
    if (!chest.feed.length) return chest.filter.first;
    return chest.feed.reduce((end, item) => Math.max(end, item.picked_at_ms), 0);
  }, [chest.feed, chest.filter.first]);

  const invalidCustomRange =
    selection.kind === "custom" &&
    (!isValidUtcRangeInput(selection.start) ||
      !isValidUtcRangeInput(selection.end));

  const fullPeriod = selection.kind === "all";
  const members = useMemo(() => {
    if (fullPeriod || !result?.start || !chest.feed.length) return chest.members;
    const startMs = Date.parse(result.start.replace(" ", "T") + "Z");
    if (!Number.isFinite(startMs)) return chest.members;
    // Allow a small pre-deposit buffer because players loot items before walking to the chest.
    return pickupsSince(chest.members, chest.feed, startMs - 90 * 60_000);
  }, [chest, fullPeriod, result?.start]);

  const totals = useMemo(
    () => lootOverview(members, fullPeriod),
    [members, fullPeriod],
  );

  const bound = useMemo(() => report?.nontradable_by_player ?? personalLoot(members), [report, members]);

  const rows = useMemo(
    () =>
      members
        .flatMap((member) =>
          member.looted_items
            .filter(
              (item) => item.quantity > 0 && !isUnlockNotification(item.item_id) && !boundKind(item.item_id),
            )
            .map((item) => ({
              ...item,
              ...liveLootDisplay(
                item.item_id,
                es ? item.name_es : item.name_en,
                es,
              ),
              player: member.player_name,
              silver: item.quantity * item.estimated_unit_value,
            })),
        )
        .sort((a, b) => b.silver - a.silver),
    [members, es],
  );

  const title =
    activity === "custom"
      ? custom.trim()
      : activityLabel(activity, language);

  const activeWindowBadge = useMemo(() => {
    if (selection.kind === "all") {
      return es ? "Todo el registro" : "Full log";
    }
    const matched = activeWindowId
      ? detectedWindows.find((w) => w.id === activeWindowId)
      : null;
    if (matched) {
      const { dateLabel, timeRange } = formatWindowClockRange(
        matched.start_utc,
        matched.end_utc,
        language,
      );
      return `${dateLabel} · ${timeRange} UTC`;
    }
    if (result?.start && result?.end) {
      const { dateLabel, timeRange } = formatWindowClockRange(
        result.start,
        result.end,
        language,
      );
      return `${dateLabel} · ${timeRange} UTC`;
    }
    if (result?.start) {
      return (es ? "Desde " : "Since ") + result.start + " UTC";
    }
    return null;
  }, [selection.kind, activeWindowId, detectedWindows, result?.start, result?.end, es, language]);

  const context = [
    chest.sample ? (es ? "Ejemplo ZvZ" : "ZvZ sample") : "",
    title,
    activeWindowBadge,
  ]
    .filter(Boolean)
    .join(" · ");

  useEffect(() => {
    if (!active || chest.sample) return;
    paste.current?.focus({ preventScroll: true });
    paste.current?.select();
  }, [active, chest.sample, appending]);

  function updateLog(text: string, append = false) {
    setAppending(false);
    const next = append ? appendChestPage(raw, text) : text;
    if (next === raw) return;
    userChoseTabRef.current = false;
    if (!append || selection.kind === "window") {
      setSelection({ kind: "auto" });
      setShowCustomRange(false);
    }
    setResult(undefined);
    setRaw(next);
  }

  useEffect(() => {
    if (!active || detail || chest.sample) return;
    function onPaste(event: ClipboardEvent) {
      if (event.target instanceof HTMLInputElement ||
          (event.target instanceof HTMLTextAreaElement && event.target !== paste.current)) return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text?.trim()) return;
      event.preventDefault();
      updateLog(text, appending);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, raw, detail, chest.sample, appending, selection]);

  useEffect(() => {
    if (!active || invalidCustomRange || !hasLog) return;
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
        if (picked && windows.length > 1) {
          chosenWindowId = picked.id;
          parsed = await api.parseChestLog(raw, {
            mode: "range_utc",
            start: picked.start_utc,
            end: picked.end_utc,
          });
          if (cancelled) return;
        } else {
          chosenWindowId = picked?.id ?? null;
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
          message: es
            ? "No hay movimientos válidos en esta ventana."
            : "No valid movements in this window.",
        });
        return;
      }

      const startStamp = parsed.time_filter?.window_start_utc;
      const startMs = startStamp
        ? Date.parse(startStamp.replace(" ", "T") + "Z")
        : NaN;
      const scopedMembers =
        selection.kind === "all" || !Number.isFinite(startMs) || !chest.feed.length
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
        language,
      );
      if (cancelled) return;

      const reviewed = reviewPlayers(nextReport);
      const missingCount = reviewed.filter((p) => p.status === 0).length;
      const deliveredCount = reviewed.length - missingCount;
      if (!userChoseTabRef.current) {
        setReviewTab(missingCount > 0 || deliveredCount === 0 ? "missing" : "delivered");
      }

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

    const timer = setTimeout(
      () =>
        check().catch(() => {
          if (!cancelled)
            setResult({
              selection,
              detectedWindows: [],
              activeWindowId: null,
              message: es
                ? "No se pudo completar la revisión."
                : "Could not complete the review.",
            });
        }),
      120,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    active,
    hasLog,
    raw,
    selection,
    invalidCustomRange,
    chest,
    sessionEndMs,
    deaths,
    language,
    es,
  ]);

  const players = useMemo(() => (report ? reviewPlayers(report) : []), [report]);
  const missingPlayers = useMemo(
    () => players.filter((p) => p.status === 0),
    [players],
  );
  const deliveredPlayers = useMemo(
    () => players.filter((p) => p.status !== 0),
    [players],
  );

  const visiblePlayers = useMemo(() => {
    const source = reviewTab === "missing" ? missingPlayers : deliveredPlayers;
    const q = playerQuery.trim().toLowerCase();
    if (!q) return source;
    return source.filter((p) => p.name.toLowerCase().includes(q));
  }, [reviewTab, missingPlayers, deliveredPlayers, playerQuery]);

  // Resolve real Albion icons for item-first player cards & opened detail drawer.
  useEffect(() => {
    if (!active || !report) return;
    let cancelled = false;

    const needed = new Set<string>();
    const detailItems = detail
      ? [
          ...report.items.filter(
            (i) => !i.item_id && i.player_name.toLowerCase() === detail,
          ),
          ...report.suspicious_withdrawals.filter(
            (w) => !w.item_id && w.player_name.toLowerCase() === detail,
          ),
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
          names.slice(i, i + 8).map(async (name) => {
            const hits = await api
              .searchMarketCatalog(name, null, 6)
              .catch(() => []);
            const target = normalizeCatalogMatch(name);
            const hit = hits.find(
              (item) =>
                normalizeCatalogMatch(item.name_es) === target ||
                normalizeCatalogMatch(item.name_en) === target,
            );
            return [name, hit?.item_id ?? ""] as const;
          }),
        );
        if (!cancelled) {
          pairs.forEach(([name]) => catalogRequestedRef.current.add(name));
          setCatalog((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
        }
      }
    }
    void resolve();
    return () => {
      cancelled = true;
    };
  }, [active, report, detail, visiblePlayers]);

  const selected = players.find((p) => p.key === detail);

  const [exportingAudit, setExportingAudit] = useState(false);
  const latestReport = useRef(report);
  latestReport.current = report;
  async function exportSheet() {
    if (sharing.current || !report) return;
    sharing.current = true;
    setExportingAudit(true);
    try {
      const mode = activity === "custom" ? chest.activity : activity;
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " · ") + " UTC";
      const sheet = auditReceiptSpec(report, mode, language, title, chest.guildName, objectives, stamp);
      const folder = await downloadAuditPng(sheet, mode);
      if (latestReport.current === report) setNotice(exportFolderNotice(folder, es) || t.officerAuditSaved);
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
          (png
            ? es
              ? "Tarjeta descargada"
              : "Card downloaded"
            : es
              ? "Aviso copiado"
              : "Copied"),
      );
      return ok;
    } catch {
      if (sharingPlayer.current === detail) setNotice(
        es ? "No se pudo exportar la tarjeta." : "Could not export the card.",
      );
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
      const activeWin = activeWindowId
        ? detectedWindows.find((w) => w.id === activeWindowId)
        : null;
      const startSeed = activeWin
        ? activeWin.start_utc.slice(11, 16)
        : result?.start?.slice(11, 16) ?? "";
      const endSeed = activeWin
        ? activeWin.end_utc.slice(11, 16)
        : result?.end?.slice(11, 16) ?? "";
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
    const opts = detectedWindows.map((win) => ({
      value: win.id,
      label: `${prefix}${formatDetectedWindowLabel(win, language)}`,
    }));
    opts.push({
      value: "__all__",
      label: `${prefix}${t.chestFullLog}`,
    });
    if (selection.kind === "custom") {
      const rangeText =
        [selection.start.trim(), selection.end.trim()].filter(Boolean).join("–") ||
        t.chestCustomRange;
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
    const match = detectedWindows.find((w) => w.id === val);
    if (match) handleSelectWindow(match);
  }

  const empty =
    "flex flex-1 flex-col items-center justify-center gap-3 2xl:gap-4 text-center text-[13.5px] text-zinc-200";
  const field =
    "flex min-w-0 flex-col gap-1.5 text-xs font-medium text-zinc-200";

  return (
    <div
      hidden={!active}
      id="studio-panel-1"
      role="tabpanel"
      aria-labelledby="studio-tab-1"
      className="grid min-h-0 flex-1 grid-cols-[minmax(0,38fr)_minmax(0,62fr)] grid-rows-[minmax(0,1fr)] gap-4 pt-4"
    >
      {/* LEFT PANE: Party loot summary + Raw chest log + Inline Window Selector */}
      <section className="loot-surface flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto p-5 2xl:gap-5 2xl:p-6 [&>*]:shrink-0">
        <header className="shrink-0 border-b border-white/[0.08] pb-3.5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-display text-[18px] font-semibold tracking-tight text-white">
              {es ? "Botín y registro" : "Loot & log"}
            </h2>
            {chest.sample && (
              <span className="flex items-center gap-2 text-xs text-zinc-300">
                <span>{es ? "Ejemplo ZvZ" : "ZvZ sample"}</span>
                {onClearSample && (
                  <>
                    <span aria-hidden className="text-zinc-500">·</span>
                    <button
                      type="button"
                      className="font-medium text-zinc-200 underline-offset-4 hover:text-white hover:underline"
                      onClick={onClearSample}
                    >
                      {es ? "Quitar ejemplo" : "Clear sample"}
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
          {(totals.players > 0 || totals.quantity > 0 || totals.direct > 0) && (
            <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <strong
                className="font-display text-[26px] leading-tight font-semibold tracking-tight text-white 2xl:text-[32px]"
                title={
                  totals.direct
                    ? (es ? "Incluye plata directa · " : "Includes direct silver · ") +
                      formatSilver(totals.direct, language)
                    : undefined
                }
              >
                {formatSilver(totals.silver, language)}
                <span className="ml-1.5 text-sm font-medium tracking-normal text-zinc-300">
                  {es ? "plata" : "silver"}
                </span>
              </strong>
              <span className="text-[12.5px] font-medium text-zinc-300">
                {t.officerTradable} · {formatSilver(totals.quantity, language)} · {t.auditPlayers} · {totals.players}
              </span>
              {totals.unpriced > 0 && (
                <span className="w-full text-xs text-amber-200">
                  {formatSilver(totals.unpriced, language)} {t.chestUnpriced}
                </span>
              )}
            </div>
          )}
        </header>

        <PersonalLootTotals totals={bound} language={language} />
        <div className="grid grid-cols-1 gap-2.5">
          <div className={field}>
            <span>{t.activityPicker}</span>
            <GlassSelect<ActivityProfile | "custom">
              label={t.activityPicker}
              value={activity}
              onChange={(val) => {
                setActivity(val);
                if (val !== "custom") onActivityChange?.(val);
              }}
              className="min-h-10"
              options={activities.map((key) => ({
                value: key,
                label: key === "custom" ? t.activityCustom : activityLabel(key, language),
              }))}
            />
          </div>
          {activity === "custom" && (
            <input
              className="wl-input h-10 min-w-0 w-full rounded-lg px-3"
              placeholder={es ? "Nombre de actividad" : "Activity name"}
              aria-label={es ? "Nombre de actividad" : "Activity name"}
              maxLength={70}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          )}
        </div>

        <div className={field}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="chest-log-textarea">
              {t.chestLogLabel}
            </label>
            {hasLog && !chest.sample && (
              <button
                type="button"
                onClick={() => updateLog("")}
                className="text-[11.5px] font-medium text-zinc-300 hover:text-white"
              >
                {es ? "Limpiar" : "Clear"}
              </button>
            )}
          </div>
          <textarea
            id="chest-log-textarea"
            ref={paste}
            readOnly={chest.sample}
            spellCheck={false}
            value={appending ? "" : raw}
            aria-label={appending ? t.pasteNextChestPage : t.chestLogLabel}
            className="wl-input h-[clamp(62px,10vh,104px)] resize-none rounded-lg p-2.5 text-xs leading-relaxed"
            placeholder={appending ? t.pasteNextChestPage : t.chestLogPaste}
            onChange={(e) => updateLog(e.target.value, appending)}
          />
          {hasLog && !chest.sample && (
            <button type="button" className="self-start py-1 text-zinc-200 hover:text-white"
              onClick={() => setAppending(!appending)}>
              {appending ? t.cancelChestPage : t.appendChestPage}
            </button>
          )}
          {(result?.parsed?.time_filter?.total_entries ?? result?.parsed?.entries.length ?? 0) >= 90 &&
            !!report?.counts_by_status.missing && (
              <p className="text-xs leading-relaxed text-zinc-300">{t.chestPageHint}</p>
            )}
        </div>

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
                className={`pandora-press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors ${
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
                    onChange={(e) => applyCustomRange(e.target.value, customEnd)}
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
                    onChange={(e) => applyCustomRange(customStart, e.target.value)}
                    className="wl-input h-8.5 rounded-lg px-2.5 text-xs tabular-nums"
                  />
                </label>
              </div>
            )}

            {filteredCaption && (
              <p className="text-[11.5px] text-zinc-300/90 tabular-nums">
                {filteredCaption}
              </p>
            )}
          </div>
        )}

        {!rows.length && bound.length ? (
          <p className="text-[13px] text-zinc-300">{t.auditNoTrade}</p>
        ) : !rows.length ? (
          <div className={empty}>
            <PackageOpen size={24} strokeWidth={1.4} className="text-zinc-300" />
            <strong className="font-display text-base font-semibold text-white">
              {es ? "Sin botín en vivo" : "No live pickups"}
            </strong>
            <p className="max-w-72 text-xs leading-relaxed text-zinc-300">
              {es
                ? "Pega un registro de cofre para revisarlo al instante o ábrelo desde una sesión de grupo."
                : "Paste a guild chest log to audit immediately, or open from a live party session."}
            </p>
            {!hasLog && !chest.sample && (
              <button
                type="button"
                onClick={onLoadSample}
                className="mt-1 text-xs font-medium text-zinc-200 underline underline-offset-4 hover:text-white"
              >
                {es ? "Probar con ejemplo ZvZ" : "Try with ZvZ sample"}
              </button>
            )}
          </div>
        ) : (
          <LootList language={language} items={active ? rows : []}
            searchText={row => [row.name, row.name_en, row.name_es, row.item_id, row.player].join(" ")}
            className="min-h-24 flex-1 divide-y divide-white/[0.07] overflow-y-auto">
            {(row, i) => (
                <li
                  className="wl-defer flex items-center gap-3 py-2.5 text-[13px] [contain-intrinsic-block-size:auto_58px]"
                  key={i}
                >
                  <AlbionItemIcon
                    itemId={row.icon}
                    alt={row.name}
                    quality={row.quality}
                    size={42}
                    className="border-0! bg-transparent!"
                  />
                  <div className="min-w-0 flex-1">
                    <div
                      className="truncate font-semibold text-white"
                      title={row.name}
                    >
                      {itemName({
                        ...row,
                        item_name: row.name,
                      })}
                    </div>
                    <span className="text-xs text-zinc-300">{row.player}</span>
                  </div>
                  <span className="text-zinc-200">×{row.quantity}</span>
                  <strong className="font-display w-24 text-right text-white">
                    {row.silver ? formatSilver(row.silver, language) : "—"}
                  </strong>
                </li>
              )}
          </LootList>
        )}
      </section>

      {/* RIGHT PANE: Framable Single-Surface Player Review */}
      <section className="loot-surface flex min-h-0 min-w-0 flex-col gap-3.5 p-5 2xl:gap-4 2xl:p-6">
        <header className="flex shrink-0 flex-wrap items-baseline justify-between gap-2.5 border-b border-white/[0.08] pb-3.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="font-display text-[18px] font-semibold tracking-tight text-white">
              {t.auditChestTitle}
            </h2>
            {activeWindowBadge && (
              <span className="truncate text-[12.5px] font-medium text-zinc-300">
                · {activeWindowBadge}
              </span>
            )}
          </div>
          {report && players.length > 0 && !chest.sample && (
            <button type="button" className="pandora-press flex items-center gap-1.5 py-1 text-xs text-zinc-300 hover:text-white disabled:opacity-50"
              disabled={exportingAudit} onClick={() => void exportSheet()}>
              <Download size={15} />{t.officerAuditPng}
            </button>
          )}
          {!!report?.total_estimated_missing_silver && (
            <span className="font-display text-[14px] font-semibold text-rose-200 tabular-nums">
              {formatSilver(report.total_estimated_missing_silver, language)}{" "}
              {es ? "plata pendiente" : "silver missing"}
            </span>
          )}
        </header>

        {/* Segmented Tabs + Instant Player Search */}
        {hasLog && players.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label={es ? "Estado de jugadores" : "Player audit status"}
              className="relative inline-flex items-center gap-1 rounded-full bg-white/[0.05] p-1"
            >
              <SlidingIndicator active={reviewTab} />
              {(
                [
                  [
                    "missing",
                    `${es ? "Faltantes" : "Missing"} (${missingPlayers.length})`,
                  ],
                  [
                    "delivered",
                    `${es ? "Entregados" : "Delivered"} (${deliveredPlayers.length})`,
                  ],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  data-tab={tabId}
                  aria-selected={reviewTab === tabId}
                  onClick={() => {
                    userChoseTabRef.current = true;
                    setReviewTab(tabId);
                  }}
                  className="pandora-press relative rounded-full px-4 py-1.5 text-[12.5px] font-semibold text-zinc-300 hover:text-white aria-selected:text-white"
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
                onChange={(e) => setPlayerQuery(e.target.value)}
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
                ? "Pega el registro del cofre de Albion con Ctrl+V. Pandora detectará automáticamente la ventana de depósitos del contenido."
                : "Paste the Albion chest log with Ctrl+V. Pandora automatically isolates the content deposit window."}
            </p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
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
                      {es
                        ? "Todos los depósitos están al día"
                        : "All deposits accounted for"}
                    </p>
                    {deliveredPlayers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          userChoseTabRef.current = true;
                          setReviewTab("delivered");
                        }}
                        className="wl-btn-secondary rounded-lg px-3.5 py-1.5 text-xs"
                      >
                        {es
                          ? `Ver ${deliveredPlayers.length} entregados`
                          : `View ${deliveredPlayers.length} delivered`}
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
              <ul className="divide-y divide-white/[0.07] pb-2">
                {active &&
                  visiblePlayers.map((row) => {
                    const isAlert = row.status === 0;
                    const isLoss = row.status === 1;
                    const isClearing = row.status === 3;
                    const { visible: thumbs, overflow } = buildCardThumbnails(
                      row,
                      catalog,
                      language,
                    );
                    const totalExpected =
                      row.deposited + row.missing + row.lost + row.resolved;
                    const deliveredTotal = row.deposited + row.resolved;
                    const progressPct =
                      totalExpected > 0
                        ? Math.round((deliveredTotal / totalExpected) * 100)
                        : 100;
                    const missingSilver = row.items.reduce(
                      (sum, it) => sum + it.estimated_missing_value,
                      0,
                    );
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
                        <button
                          type="button"
                          aria-label={`${actionLabel} · ${row.name}`}
                          aria-haspopup="dialog"
                          onClick={() => {
                            setNotice("");
                            setDetail(row.key);
                          }}
                          className="pandora-sunlight-hover group relative flex w-full flex-col gap-3 rounded-xl px-3.5 py-3.5 pl-4.5 text-left transition-colors hover:bg-white/[0.05] focus-visible:bg-white/[0.06]"
                        >
                          {/* Subtle 2.5px status indicator bar */}
                          <span
                            aria-hidden="true"
                            className={`absolute inset-y-3 left-0.5 w-[2.5px] rounded-full ${
                              isAlert
                                ? "bg-rose-400/90"
                                : isLoss || isClearing
                                  ? "bg-zinc-300/55"
                                  : "bg-emerald-400/75"
                            }`}
                          />

                          {/* Row Header: Crisp Typographic Hierarchy */}
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                              <strong
                                className="font-display truncate text-[16px] font-semibold tracking-tight text-white"
                                title={row.name}
                              >
                                {row.name}
                              </strong>

                              {isAlert ? (
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] font-medium tabular-nums">
                                  {row.missing > 0 && (
                                    <span className="font-semibold text-rose-200">
                                      {es ? "Faltan" : "Missing"} {row.missing}
                                    </span>
                                  )}
                                  {row.missing > 0 && row.withdrawn > 0 && (
                                    <span aria-hidden className="text-zinc-500">·</span>
                                  )}
                                  {row.withdrawn > 0 && (
                                    <span className="font-semibold text-amber-200">
                                      {es ? "Retiro" : "Withdrew"} −{row.withdrawn}
                                    </span>
                                  )}
                                  {missingSilver > 0 && (
                                    <>
                                      <span aria-hidden className="text-zinc-500">·</span>
                                      <span className="text-rose-200/85">
                                        ~{formatCompactSilver(missingSilver, language)}
                                      </span>
                                    </>
                                  )}
                                </span>
                              ) : isClearing ? (
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] font-medium text-zinc-300 tabular-nums">
                                  <span className="font-semibold text-zinc-100">
                                    {TEXT[language].chestClearing}
                                  </span>
                                  <span aria-hidden className="text-zinc-500">·</span>
                                  <span>−{row.withdrawn}</span>
                                  {row.deposited > 0 && (
                                    <>
                                      <span aria-hidden className="text-zinc-500">·</span>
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
                                      ? `${es ? "Pérdida al morir" : "Lost on death"} · ${row.lost}`
                                      : es
                                        ? "Al día"
                                        : "Clear"}
                                  {isLoss && row.deposited > 0
                                    ? ` · ${es ? "Perdido" : "Lost"} ${row.lost}`
                                    : ""}
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-3">
                              {isAlert && totalExpected > 0 && (
                                <div
                                  className="hidden items-center gap-2 sm:flex"
                                  title={`${deliveredTotal}/${totalExpected}`}
                                >
                                  <span className="h-1 w-14 overflow-hidden rounded-full bg-white/[0.12]">
                                    <span
                                      className="block h-full rounded-full bg-zinc-200/80"
                                      style={{ width: `${progressPct}%` }}
                                    />
                                  </span>
                                  <span className="text-[11.5px] font-medium text-zinc-300 tabular-nums">
                                    {deliveredTotal}/{totalExpected}
                                  </span>
                                </div>
                              )}
                              <span className="inline-flex items-center gap-0.5 text-[12px] font-medium text-zinc-300 group-hover:text-white">
                                {es ? "Detalle" : "Details"}
                                <ChevronRight size={14} aria-hidden />
                              </span>
                            </div>
                          </div>

                          {/* Larger Official Albion Item Art without Nested Boxes */}
                          {thumbs.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2.5">
                              {thumbs.map((thumb) => (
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
                                  {thumb.enchantment > 0 && (
                                    <span className="tabular-nums absolute bottom-0.5 left-0.5 rounded bg-black/80 px-1 text-[10px] leading-tight font-bold text-zinc-100">
                                      .{thumb.enchantment}
                                    </span>
                                  )}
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
                      </li>
                    );
                  })}
              </ul>
            )}
          </div>
        )}

        <footer className="mt-auto flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-white/[0.08] pt-3.5 text-xs text-zinc-300">
          <span role="status" className="mr-auto min-w-0 flex-1 basis-32 wrap-anywhere">
            {chest.sample
              ? es
                ? "Ejemplo sin historial"
                : "Sample · No history"
              : notice || t.auditSyncNote}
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
            className="wl-gold-action flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5"
            disabled={hasLog && !report}
            onClick={() =>
              onReturn(
                report && !chest.sample
                  ? auditPendingReturns(report, chest.members)
                  : undefined,
                report && !chest.sample ? bound : undefined,
              )
            }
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
          status={statuses[selected.status][es ? 0 : 1]}
          tone={statuses[selected.status][2]}
          context={context}
          catalog={catalog}
          notice={notice}
          onClose={() => setDetail(undefined)}
          onShare={(card, png) => share(card, png)}
          onLoss={(item) => {
            setDetail(undefined);
            setResult(undefined);
            setDeaths((prev) => [
              ...prev,
              {
                player: item.player_name,
                item_id: item.item_id,
                item_name: item.item_name,
                enchantment: item.enchantment,
                quality: item.quality,
                quantity: item.quantity_missing,
                kill_event_id: null,
              },
            ]);
          }}
        />
      )}
    </div>
  );
}
