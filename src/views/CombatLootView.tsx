import { useQuoteClock } from "../lib/useQuoteClock";
import { formatClock, formatRecordedClock } from "../lib/clock";
import {
    Check,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    ClipboardPaste,
    Clock,
    Coins,
    Copy,
    Download,
    Eye,
    History,
    Image as ImageIcon,
    ShieldAlert,
    Skull,
    Trash2,
    Users,
    X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { EmptyStateArt } from "../components/BannerArt";
import { CombatLootSession, EndSessionButton } from "../components/CombatLootSession";
import { GlassSelect } from "../components/GlassSelect";
import { LootSplitStudio } from "../components/LootSplitStudio";
import { PartyWorkspace } from "../components/PartyWorkspace";
import { PersonalLootTotals } from "../components/PersonalLootTotals";
import { ReceiptBannerEditorModal } from "../components/ReceiptBannerEditorModal";
import type { SplitChestSnapshot } from "../components/SplitChest";
import { ReceiptExportActions, SplitSummaryCard } from "../components/SplitReceiptPreview";
import { InlineEmptyState } from "../components/ui";
import { useChestPages } from "../components/useChestPages";
import { ZvzWorkspace } from "../components/ZvzWorkspace";
import { cleanLootName } from "../lib/albionItems";
import { auditKey, auditRows, deliveryLabel, reviewPlayers } from "../lib/chestReview";
import { activityLabel, formatCompactSilver, formatSilver, serverLabel, TEXT } from "../lib/i18n";
import { readLootPrices, subscribeLootPrices } from "../lib/aodpCache";
import { profitRevision, readCustody, replaceLootCapture, subscribeCapture, subscribeProfit } from "../lib/lootCapture";
import { isMarketLoot, selectPartyLoot, selectPersonalLoot } from "../lib/lootState";
import { stressParty } from "../lib/party";
import {
    auditPendingReturns,
    auditPeriods,
    parseAuditLog,
    reviewPartyChest,
    type AuditPeriod,
    type AuditWindow,
} from "../lib/partyAudit";
import { firstPartyPickup, observeParty, pickupsSince, sameParty } from "../lib/partyHistory";
import { ACTIVITIES } from "../lib/presets";
import {
    computeHourlyRate,
    hasLiveSessionActivity,
    loadLiveSession,
    mergeSession,
    normalizeLiveSession,
    saveLiveSession,
    type LiveSessionState,
} from "../lib/session";
import { useDismissLayer } from "../lib/shortcuts";
import {
    formatReceiptDiscordText,
    isGuildDeposit,
    pingRecordToCardData,
    withReceiptBackground,
    type ReceiptMissingPlayer,
} from "../lib/splitReceipt";
import { api, copyToClipboard } from "../lib/tauri";
import { DESKTOP_RELEASES_URL, isTauriRuntime } from "../lib/webAdapter.ts";
import { freezeOfficerLoot } from "../lib/zvz";
import { createZvZParty, ctaChest, exampleChest } from "../lib/zvzExample";
import type {
    ActivityProfile,
    AlbionServer,
    AuditItemRecord,
    AuditReport,
    ChestParseResult,
    CombatLootLiveUpdate,
    DeathLossEntry,
    GuildProfile,
    Language,
    ListenerStatusPayload,
    ManualResolution,
    PingSplitRecord,
    PlayerProfileSnapshot,
    SuspiciousWithdrawal,
    ZvzSnapshot,
} from "../types/endurance";

interface CombatLootViewProps {
    language: Language;
    server?: AlbionServer;
    activePlayerName?: string | null;
    listenerStatus: ListenerStatusPayload | null;
    onListenerStatus: (status: ListenerStatusPayload) => void;
    captureAdapter?: string | null;
    activeProfile: GuildProfile | null;
    playerSnapshot: PlayerProfileSnapshot | null;
    onSwitchToDetectedProfile?: (targetServer: AlbionServer, detectedName: string | null) => Promise<boolean>;
    onCaptureSaved?: (patch: {
        live_capture_enabled: boolean;
        capture_adapter: string | null;
        capture_debug_log: boolean;
    }) => void;
    onOpenSettings?: () => void;
    onAuditReady?: (summary: { totalPlayers: number; missingPlayers: number }) => void;
    onNotify: (msg: string) => void;
}

type CombatLootSubTab = "solo" | "party" | "zvz";

type RowFilter = "all" | "missing" | "clear";

function formatLootName(name: string, enchantment: number): string {
    const clean = cleanLootName(name);
    return enchantment > 0 && !clean.endsWith(`.${enchantment}`) ? `${clean} .${enchantment}` : clean;
}

function buildItemIdWithEnchant(baseId: string | null | undefined, enchantment: number): string {
    const clean = (baseId ?? "").trim().toUpperCase();
    if (!clean) return "";
    if (enchantment > 0 && !clean.includes("@") && !clean.includes("_LEVEL")) {
        return `${clean}@${enchantment}`;
    }
    return clean;
}

interface UnifiedPlayerRow {
    playerName: string;
    lootedItems: AuditItemRecord[];
    depositedItems: AuditItemRecord[];
    missingItems: AuditItemRecord[];
    withdrawals: SuspiciousWithdrawal[];
    totalLooted: number;
    totalDeposited: number;
    totalMissing: number;
    missingSilver: number;
    hasIssue: boolean;
}

function currentUtcHourHHMM(): string {
    const date = new Date();
    date.setUTCMinutes(0, 0, 0);
    return formatClock(date, { utc: true });
}

function shiftUtcHHMM(hhmm: string, deltaHours: number): string {
    const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
    const h = match ? Number(match[1]) : new Date().getUTCHours();
    const m = match ? Number(match[2]) : 0;
    const nextH = (((h + deltaHours) % 24) + 24) % 24;
    return `${String(nextH).padStart(2, "0")}:${String(Math.min(59, Math.max(0, m))).padStart(2, "0")}`;
}

export function CombatLootView({
    language,
    server,
    activePlayerName,
    listenerStatus,
    onListenerStatus,
    captureAdapter = null,
    activeProfile,
    playerSnapshot,
    onSwitchToDetectedProfile,
    onCaptureSaved,
    onOpenSettings,
    onAuditReady,
    onNotify,
}: CombatLootViewProps) {
    const t = TEXT[language];
    const isEs = language === "es";
    const isTauri = isTauriRuntime();

    const [subTab, setSubTab] = useState<CombatLootSubTab>("solo");
    const [example, setExample] = useState<ReturnType<typeof createZvZParty> | null>(null);
    const [ctaDemoNonce, setCtaDemoNonce] = useState(0);
    const subTabIndex = subTab === "zvz" ? 2 : subTab === "party" ? 1 : 0;

    // ── TAB 1: Individual (Live Personal Farming Session) ─────────────────────
    const [session, setSession] = useState<LiveSessionState>(() => loadLiveSession());
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [sampledAt, setSampledAt] = useState(() => Date.now());

    const sessionRef = useRef<LiveSessionState>(session);
    sessionRef.current = session;

    useEffect(() => {
        let saved = sessionRef.current;
        const persist = () => {
            if (saved === sessionRef.current) return;
            saved = sessionRef.current;
            saveLiveSession(saved);
        };
        const timer = setInterval(persist, 5_000);
        window.addEventListener("pagehide", persist);
        return () => {
            clearInterval(timer);
            window.removeEventListener("pagehide", persist);
            persist();
        };
    }, []);

    type PartyFrame = { live: CombatLootLiveUpdate; history: ReturnType<typeof observeParty> };
    const [party, setParty] = useState<PartyFrame>();
    const latestParty = useRef<PartyFrame | undefined>(undefined);
    const pending = useRef<{
        session?: LiveSessionState;
        sampledAt?: number;
        party?: PartyFrame;
        clearExample?: boolean;
    }>({});

    useEffect(() => {
        // One React commit for the clock, packet bursts and late price corrections.
        // Always consume pickups before coalescing so the history can span rotations.
        let firstSession = true;
        function flush() {
            if (document.hidden) return;
            const frame = pending.current;
            pending.current = {};
            if (frame.clearExample) setExample(null);
            if (frame.session) {
                const next = firstSession ? frame.session : mergeSession(sessionRef.current, frame.session);
                firstSession = false;
                if (next !== sessionRef.current) {
                    setSampledAt(frame.sampledAt ?? Date.now());
                    setSession(next);
                }
            }
            if (frame.party) {
                const next = frame.party;
                setParty(prev => (prev?.history === next.history && sameParty(prev.live, next.live) ? prev : next));
            }
            if ((frame.session ?? sessionRef.current).status === "active") {
                const now = Date.now();
                setNowMs(prev => (frame.session || now - prev >= 1000 ? now : prev));
            }
        }
        const stopCapture = subscribeCapture(({ session: value, party: next }, event) => {
            if (value) {
                pending.current.session = value;
                pending.current.sampledAt = Date.now();
                pending.current.clearExample ||= event && value.status === "active";
            }
            if (next) {
                latestParty.current = next;
                pending.current.party = next;
                pending.current.clearExample ||= next.live.in_party || (event && next.live.connected);
            }
            if (!event) flush();
        });
        const timer = setInterval(flush, 250);
        document.addEventListener("visibilitychange", flush);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", flush);
            stopCapture();
            pending.current = {};
        };
    }, []);

    function handleSessionEnded(snap: Awaited<ReturnType<typeof api.resetLiveSession>>) {
        pending.current = {};
        setSampledAt(Date.now());
        const reset = normalizeLiveSession(snap.session);
        replaceLootCapture(reset, snap.combat_loot);
        setSession(reset);
        onListenerStatus(snap.listener_status);
        latestParty.current = { live: snap.combat_loot, history: observeParty(snap.combat_loot) };
        setParty(latestParty.current);
    }

    const isSessionActive = session.status === "active" || listenerStatus?.state === "connected";
    const needsPermission = listenerStatus?.state === "permission_required" || listenerStatus?.state === "error";
    const needsNpcap =
        needsPermission && listenerStatus?.diagnostic?.os === "windows" && listenerStatus.diagnostic.needs_permission;
    const detectionAction = needsNpcap
        ? isEs
            ? "Configurar Npcap"
            : "Set up Npcap"
        : isEs
          ? "Activar detección"
          : "Enable detection";
    const isListenerDisabled = listenerStatus?.state === "disabled";
    const effectiveElapsedMs =
        session.status === "active" && session.startedAt
            ? session.elapsedMs + Math.max(0, nowMs - sampledAt)
            : session.elapsedMs;
    const sessionHasData = hasLiveSessionActivity(session);

    // ── TAB 2: Grupo (Party & Reparto) ────────────────────────────────────────
    const initialActivity: ActivityProfile = activeProfile?.economy.default_activity ?? "world_boss";
    const initialUtcHHMM = useMemo(() => currentUtcHourHHMM(), []);
    const [activity, setActivity] = useState<ActivityProfile>(initialActivity);
    const [sessionUtcHHMM, setSessionUtcHHMM] = useState<string>(initialUtcHHMM);
    const [timePreset, setTimePreset] = useState<AuditPeriod>("session");
    const [manualSinceUtc, setManualSinceUtc] = useState(initialUtcHHMM);
    const [detail, setDetail] = useState<"audit" | "history" | null>(null);

    const { raw: rawChestLog, replace: setRawChestLog, pastePage, pages, warning } = useChestPages("", isEs);
    const [tolerance, setTolerance] = useState(120);
    const [zvzFame, setZvzFame] = useState(false);
    useEffect(() => {
        if (warning) onNotify(warning);
    }, [warning, onNotify]);
    const [chestPreview, setChestPreview] = useState<ChestParseResult | null>(null);
    const [deathLosses, setDeathLosses] = useState<DeathLossEntry[]>([]);
    const [resolutions, setResolutions] = useState<ManualResolution[]>([]);
    const liveCombatLoot = party?.live ?? null;
    const partyHistory = party?.history;

    const auditRequest = useRef(0);
    const [auditReport, setAuditReport] = useState<AuditReport | null>(null);

    const [resolvedIcons, setResolvedIcons] = useState<Record<string, string>>({});

    const [rowFilter, setRowFilter] = useState<RowFilter>("all");
    const [originalChest, setOriginalChest] = useState<{
        rawChestLog: string;
        pages: number;
        timePreset: AuditPeriod;
        manualSinceUtc: string;
        sessionUtcHHMM: string;
    }>();
    const chestModalOpen = !!originalChest;
    function openChestModal() {
        setOriginalChest({ rawChestLog, pages, timePreset, manualSinceUtc, sessionUtcHHMM });
    }
    function cancelChestModal() {
        if (!originalChest) return;
        setRawChestLog(originalChest.rawChestLog, originalChest.pages);
        setTimePreset(originalChest.timePreset);
        setManualSinceUtc(originalChest.manualSinceUtc);
        setSessionUtcHHMM(originalChest.sessionUtcHHMM);
        setOriginalChest(undefined);
    }
    const [split, setSplit] = useState<{
        names: string[];
        silver: number;
        chest: SplitChestSnapshot;
        missing: ReceiptMissingPlayer[];
    } | null>(null);
    useDismissLayer(chestModalOpen, cancelChestModal);
    const studioOpen = split !== null;
    const [busy, setBusy] = useState(false);
    const [resolvingMismatch, setResolvingMismatch] = useState(false);
    const capturePending = useRef(false);
    const [enablingCapture, setEnablingCapture] = useState(false);
    const [copiedSummary, setCopiedSummary] = useState(false);

    const [pingHistory, setPingHistory] = useState<PingSplitRecord[]>([]);
    const [pingFilter, setPingFilter] = useState<"all" | ActivityProfile>("all");
    const [viewingId, setViewingId] = useState<string | null>(null);
    const viewingPing = viewingId ? pingHistory.find(record => record.id === viewingId) : null;
    const [copiedPingId, setCopiedPingId] = useState<string | null>(null);

    const contentTitle = `${activityLabel(activity, language)} · ${sessionUtcHHMM} UTC`;

    function applySessionUtcHour(nextHHMM: string) {
        const clean = nextHHMM.trim();
        if (!/^\d{2}:\d{2}$/.test(clean)) return;
        setSessionUtcHHMM(clean);
        setTimePreset("manual");
        setManualSinceUtc(clean);
    }

    useEffect(() => {
        let active = true;
        api.listPingSplits(null, 200)
            .then(records => {
                if (active) setPingHistory(records);
            })
            .catch(() => {
                /* ignore outside Tauri */
            });

        return () => {
            active = false;
            auditRequest.current++;
        };
    }, []);

    // Photon membership is authoritative. A pasted chest may contain former
    // members or other guild players and must never change this roster.
    const marketServer = server ?? "americas";
    const prices = useSyncExternalStore(subscribeLootPrices, readLootPrices);
    const quoteNow = useQuoteClock();
    useSyncExternalStore(subscribeProfit, profitRevision);
    const custody = readCustody(marketServer, activePlayerName ?? "", session.startedAt);
    const personalLoot = useMemo(() => selectPersonalLoot(session, custody, marketServer, prices, quoteNow),
        [session, custody, marketServer, prices, quoteNow]);
    const { rows: partyRows, partySilver, feed: pricedFeed } = useMemo(() => selectPartyLoot(
        liveCombatLoot?.party_members ?? [], partyHistory?.feed ?? [], marketServer, prices, quoteNow,
    ), [liveCombatLoot?.party_members, partyHistory?.feed, marketServer, prices, quoteNow]);
    const partyCount = example?.rows.length ?? liveCombatLoot?.party_member_count ?? 0;

    const lootToPrice = useRef({ session, members: liveCombatLoot?.party_members, custody });
    lootToPrice.current = { session, members: liveCombatLoot?.party_members, custody };
    useEffect(() => {
        if (!isTauri) return;
        const requested = new Map<string, number>();
        const refresh = () => {
            if (document.hidden) return;
            const now = Date.now();
            const groups = new Map<number, Set<string>>();
            const add = (id: string, quality: number) => {
                if (!isMarketLoot(id) || (requested.get(quality + ":" + id) ?? 0) > now) return;
                const items = groups.get(quality) ?? new Set<string>();
                items.add(id);
                groups.set(quality, items);
            };
            const current = lootToPrice.current;
            for (const item of current.session.recentPickups) add(item.itemId, item.quality);
            for (const item of current.session.resources) add(item.itemId, item.quality);
            for (const member of current.members ?? [])
                for (const item of member.looted_items) add(item.item_id, item.quality);
            for (const item of current.custody) add(item.itemId, item.quality);
            let budget = 2;
            for (const [quality, ids] of groups) {
                const items = [...ids];
                for (let offset = 0; offset < items.length && budget > 0; offset += 20) {
                    const item_ids = items.slice(offset, offset + 20);
                    budget--;
                    for (const id of item_ids) requested.set(quality + ":" + id, now + 60_000);
                    void api.fetchMarketPrices({ server: marketServer, item_ids, locations: [], quality })
                        .catch(() => undefined);
                }
            }
        };
        refresh();
        const timer = setInterval(refresh, 15_000);
        return () => clearInterval(timer);
    }, [marketServer, isTauri]);

    const partyMembers = useMemo(() => partyRows.map(({ member }) => member), [partyRows]);
    const liveLootSignature = useMemo(
        () =>
            rawChestLog
                ? partyMembers
                      .flatMap(member =>
                          member.looted_items.map(
                              item =>
                                  `${member.player_name}:${item.item_id}:${item.quality}:${item.quantity}:${item.estimated_unit_value}`,
                          ),
                      )
                      .join("\n")
                : "",
        [partyMembers, rawChestLog],
    );

    const firstPickup = useMemo(
        () => partyHistory?.first ?? firstPartyPickup(partyMembers, []),
        [partyMembers, partyHistory],
    );
    const activeTimeFilter = useMemo<AuditWindow>(
        () => ({
            period: timePreset === "session" && firstPickup === null ? "all" : timePreset,
            time: manualSinceUtc.trim(),
            first: firstPickup,
        }),
        [timePreset, manualSinceUtc, firstPickup],
    );

    const recomputeContent = useCallback(
        async (params: {
            chestRaw: string;
            deaths: DeathLossEntry[];
            manualRes: ManualResolution[];
            filter: AuditWindow;
        }) => {
            const request = ++auditRequest.current;
            const hasChest = params.chestRaw.trim().length > 0;
            if (!hasChest) {
                setBusy(false);
                setChestPreview(null);
                setAuditReport(null);
                return;
            }

            setBusy(true);
            try {
                const chestRes = await parseAuditLog(params.chestRaw, params.filter);
                if (request !== auditRequest.current) return;

                const stamp = chestRes.time_filter?.window_start_utc;
                const report = await reviewPartyChest(
                    chestRes,
                    {
                        members:
                            stamp && params.filter.period !== "session"
                                ? pickupsSince(
                                      partyMembers,
                                      partyHistory?.feed ?? [],
                                      Date.parse(stamp.replace(" ", "T") + "Z"),
                                  )
                                : partyMembers,
                        deaths: params.deaths,
                        resolutions: params.manualRes,
                        guild: activeProfile?.members ?? [],
                    },
                    language, tolerance,
                );
                if (request !== auditRequest.current) return;
                setChestPreview(chestRes);
                setAuditReport(report ?? null);
                if (report && report.players.length > 0 && onAuditReady) {
                    const missingPlayers = auditRows(reviewPlayers(report), true).length;
                    onAuditReady({
                        totalPlayers: report.players.length,
                        missingPlayers,
                    });
                }
            } catch (err) {
                if (request === auditRequest.current) onNotify(String(err));
            } finally {
                if (request === auditRequest.current) setBusy(false);
            }
        },
        [activeProfile?.members, onAuditReady, onNotify, partyMembers, partyHistory, language, tolerance],
    );

    useEffect(() => {
        if (chestModalOpen) return;
        if (!rawChestLog.trim()) {
            setBusy(false);
            setChestPreview(null);
            setAuditReport(null);
            return;
        }
        const timer = setTimeout(() => {
            void recomputeContent({
                chestRaw: rawChestLog,
                deaths: deathLosses,
                manualRes: resolutions,
                filter: activeTimeFilter,
            });
        }, 150);
        return () => {
            clearTimeout(timer);
            auditRequest.current++;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTimeFilter, liveLootSignature, rawChestLog, chestModalOpen, tolerance]);

    useEffect(() => {
        if (!auditReport) return;
        const missingNames = new Set<string>();
        for (const item of auditReport.items) {
            if (item.item_id) continue;
            const key = item.item_name.trim().toLowerCase();
            if (!key || resolvedIcons[key]) continue;
            missingNames.add(item.item_name.trim());
        }
        if (missingNames.size === 0) return;

        let cancelled = false;
        void (async () => {
            const additions: Record<string, string> = {};
            for (const name of missingNames) {
                const key = name.toLowerCase();
                if (cancelled) return;
                try {
                    const hits = await api.searchMarketCatalog(name, null, 1);
                    if (hits[0]?.item_id) {
                        additions[key] = hits[0].item_id;
                    }
                } catch {
                    /* ignore */
                }
            }
            if (!cancelled && Object.keys(additions).length > 0) {
                setResolvedIcons(prev => ({ ...prev, ...additions }));
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [auditReport]);

    // Global Ctrl+V listener when on Grupo tab and not focused inside an editable field
    useEffect(() => {
        if (subTab !== "party" || example) return;
        function handleWindowPaste(e: ClipboardEvent) {
            if (chestModalOpen || studioOpen || viewingPing) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
                return;
            }
            const text = e.clipboardData?.getData("text/plain") ?? "";
            if (!text.trim()) return;
            e.preventDefault();
            void pastePage(text).then(next => {
                if (next) setDetail("audit");
            });
        }
        window.addEventListener("paste", handleWindowPaste);
        return () => window.removeEventListener("paste", handleWindowPaste);
    }, [
        subTab,
        pastePage,
        example,
        chestModalOpen,
        studioOpen,
        viewingPing,
        deathLosses,
        resolutions,
        activeTimeFilter,
        recomputeContent,
        onNotify,
        isEs,
    ]);

    async function handleQuickPasteChest() {
        try {
            const text = await navigator.clipboard.readText();
            if (text && text.trim().length > 0) {
                if (await pastePage(text)) setDetail("audit");
                return;
            }
        } catch {
            /* fallback to paste drawer */
        }
        openChestModal();
    }

    function handleApplyChestModal() {
        // Closing triggers the debounced audit once with the committed values.
        setOriginalChest(undefined);
        setDetail(rawChestLog.trim() ? "audit" : null);
    }

    function handleClearContent() {
        auditRequest.current++;
        setBusy(false);
        const freshHHMM = currentUtcHourHHMM();
        setSessionUtcHHMM(freshHHMM);
        setDetail(null);
        setTimePreset("session");
        setManualSinceUtc(freshHHMM);
        setRawChestLog("");
        setChestPreview(null);
        setDeathLosses([]);
        setResolutions([]);
        setAuditReport(null);
        setRowFilter("all");
    }

    async function handleResolveItem(item: AuditItemRecord) {
        const nextRes: ManualResolution[] = [
            ...resolutions,
            {
                player: item.player_name,
                item_key: item.item_key,
                quantity: item.quantity_missing,
                note: isEs ? "Devuelto" : "Returned",
            },
        ];
        setResolutions(nextRes);
        await recomputeContent({
            chestRaw: rawChestLog,
            deaths: deathLosses,
            manualRes: nextRes,
            filter: activeTimeFilter,
        });
    }

    async function handleMarkLostOnDeath(item: AuditItemRecord) {
        const nextDeaths: DeathLossEntry[] = [
            ...deathLosses,
            {
                player: item.player_name,
                item_id: item.item_id,
                item_name: item.item_name,
                enchantment: item.enchantment,
                quality: item.quality,
                quantity: item.quantity_missing,
                kill_event_id: null,
            },
        ];
        setDeathLosses(nextDeaths);
        await recomputeContent({
            chestRaw: rawChestLog,
            deaths: nextDeaths,
            manualRes: resolutions,
            filter: activeTimeFilter,
        });
    }

    const resolveIconForItem = useCallback(
        (item: AuditItemRecord): string => {
            if (item.item_id) {
                return buildItemIdWithEnchant(item.item_id, item.enchantment);
            }
            const lookedUp = resolvedIcons[item.item_name.trim().toLowerCase()];
            if (lookedUp) {
                return buildItemIdWithEnchant(lookedUp, item.enchantment);
            }
            return "";
        },
        [resolvedIcons],
    );

    const playerRows = useMemo<UnifiedPlayerRow[]>(() => {
        const itemsByPlayer = new Map<string, AuditItemRecord[]>();
        const withdrawalsByPlayer = new Map<string, SuspiciousWithdrawal[]>();
        const rows: UnifiedPlayerRow[] = [];

        if (auditReport) {
            for (const item of auditReport.items) {
                const key = auditKey(item.player_name);
                const arr = itemsByPlayer.get(key) ?? [];
                arr.push(item);
                itemsByPlayer.set(key, arr);
            }

            for (const w of auditReport.suspicious_withdrawals) {
                const key = auditKey(w.player_name);
                const arr = withdrawalsByPlayer.get(key) ?? [];
                arr.push(w);
                withdrawalsByPlayer.set(key, arr);
            }

            for (const p of auditReport.players) {
                const key = auditKey(p.player_name);
                const items = itemsByPlayer.get(key) ?? [];
                const withdrawals = (withdrawalsByPlayer.get(key) ?? []).filter(w => !w.clearing_sweep);
                const lootedItems = items.filter(i => i.quantity_looted > 0);
                const depositedItems = items.filter(i => i.quantity_deposited > 0);
                const missingItems = items.filter(i => i.quantity_missing > 0 && !i.clearing_sweep);
                const hasIssue = missingItems.length > 0 || withdrawals.length > 0;

                rows.push({
                    playerName: p.player_name,
                    lootedItems,
                    depositedItems,
                    missingItems,
                    withdrawals,
                    totalLooted: p.total_looted,
                    totalDeposited: p.total_deposited,
                    totalMissing: p.total_missing,
                    missingSilver: p.estimated_missing_silver,
                    hasIssue,
                });
            }
        }

        return rows.sort((a, b) => b.missingSilver - a.missingSilver);
    }, [auditReport]);

    const deliveredRows = useMemo(() => {
        if (!auditReport) return [];
        const delivered = new Set(auditRows(reviewPlayers(auditReport), "delivered").map(row => row.key));
        return playerRows.filter(row => delivered.has(auditKey(row.playerName)));
    }, [auditReport, playerRows]);
    const withdrawals = auditReport?.suspicious_withdrawals.filter(w => !w.clearing_sweep) ?? [];
    const visibleRows = useMemo(() => {
        if (rowFilter === "missing") return playerRows.filter(r => r.hasIssue);
        if (rowFilter === "clear") return deliveredRows;
        return playerRows;
    }, [playerRows, rowFilter, deliveredRows]);

    const activeChestSilver = useMemo(() => {
        if (auditReport) {
            const depositedSum = auditReport.items.reduce(
                (sum, item) => sum + item.quantity_deposited * item.estimated_unit_value,
                0,
            );
            if (depositedSum > 0) return depositedSum;
            const lootedSum = auditReport.items.reduce(
                (sum, item) => sum + item.quantity_looted * item.estimated_unit_value,
                0,
            );
            if (lootedSum > 0) return lootedSum;
        }
        return 0;
    }, [auditReport]);

    const missingPlayersAlert = useMemo(
        () => (auditReport ? auditPendingReturns(auditReport, partyMembers) : []),
        [auditReport, partyMembers],
    );

    const filterSummary = chestPreview?.time_filter ?? null;
    const filteredPings = useMemo(() => {
        if (pingFilter === "all") return pingHistory;
        return pingHistory.filter(p => p.activity_type === pingFilter);
    }, [pingHistory, pingFilter]);

    const totalFilteredPingSilver = useMemo(
        () => filteredPings.reduce((sum, p) => sum + p.net_chest_silver, 0),
        [filteredPings],
    );

    async function handleEnableLiveDetection() {
        if (needsPermission && onOpenSettings) {
            onOpenSettings();
            return;
        }
        if (capturePending.current) return;
        capturePending.current = true;
        setEnablingCapture(true);
        try {
            const preferredAdapter = captureAdapter ?? null;
            const next = await api.configureLiveCapture({
                enabled: true,
                adapter_id: preferredAdapter,
                debug_log_enabled: listenerStatus?.debug_log_enabled ?? false,
            });
            onListenerStatus(next);
            onCaptureSaved?.({
                live_capture_enabled: next.enabled,
                capture_adapter: preferredAdapter,
                capture_debug_log: next.debug_log_enabled,
            });
            if ((next.state === "permission_required" || next.state === "error") && onOpenSettings) {
                onOpenSettings();
            } else {
                onNotify(isEs ? "Detección en vivo activada." : "Live detection enabled.");
            }
        } catch (err) {
            if (onOpenSettings) {
                onOpenSettings();
            } else {
                onNotify(String(err));
            }
        } finally {
            capturePending.current = false;
            setEnablingCapture(false);
        }
    }

    async function copySummary(lines: string[]) {
        if (!(await copyToClipboard(lines.join("\n")))) return;
        setCopiedSummary(true);
        onNotify(t.copied);
        setTimeout(() => setCopiedSummary(false), 1800);
    }

    function copyLiveSummary() {
        return copySummary([
            contentTitle,
            ...partyRows.map(
                ({ member, silver }) =>
                    `${member.player_name} · ${formatSilver(member.damage, language)} ${isEs ? "de daño" : "damage"} · ${formatSilver(member.healing, language)} ${isEs ? "de curación" : "healing"} · ${formatSilver(silver, language)} ${isEs ? "plata" : "silver"}`,
            ),
            `Total · ${formatSilver(partySilver, language)} ${isEs ? "plata" : "silver"}`,
        ]);
    }

    async function handleCopyPartySummary() {
        if (visibleRows.length === 0) return;

        const ranked = [...visibleRows]
            .map(row => {
                const lootedSilver = row.lootedItems.reduce(
                    (sum, it) => sum + it.quantity_looted * it.estimated_unit_value,
                    0,
                );
                const depositedSilver = row.depositedItems.reduce(
                    (sum, it) => sum + it.quantity_deposited * it.estimated_unit_value,
                    0,
                );
                const displaySilver = lootedSilver > 0 ? lootedSilver : depositedSilver;
                const itemCount = row.totalLooted > 0 ? row.totalLooted : row.totalDeposited;
                return { row, displaySilver, itemCount };
            })
            .sort((a, b) => {
                if (b.displaySilver !== a.displaySilver) {
                    return b.displaySilver - a.displaySilver;
                }
                if (b.itemCount !== a.itemCount) return b.itemCount - a.itemCount;
                return a.row.playerName.localeCompare(b.row.playerName);
            });

        const currency = isEs ? "plata" : "silver";
        const lines: string[] = [`**${isEs ? "Resumen de botín" : "Party loot summary"} · ${contentTitle}**`];

        ranked.forEach(({ row, displaySilver, itemCount }, idx) => {
            const itemLabel =
                itemCount === 1 ? (isEs ? "1 objeto" : "1 item") : isEs ? `${itemCount} objetos` : `${itemCount} items`;
            const parts: string[] = [];
            if (itemCount > 0) parts.push(itemLabel);
            if (displaySilver > 0) {
                parts.push(`~${formatCompactSilver(displaySilver, language)} ${currency}`);
            }
            if (row.totalMissing > 0) {
                const missingNote =
                    row.missingSilver > 0
                        ? `${isEs ? "Faltan" : "Missing"} ${row.totalMissing} (~${formatCompactSilver(row.missingSilver, language)} ${currency})`
                        : `${isEs ? "Faltan" : "Missing"} ${row.totalMissing}`;
                parts.push(missingNote);
            } else if (row.withdrawals.length > 0) {
                const wdTotal = row.withdrawals.reduce((s, w) => s + w.net_withdrawn, 0);
                parts.push(isEs ? `Retiros sin devolver: ${wdTotal}` : `Unreturned withdrawals: ${wdTotal}`);
            } else if (itemCount > 0) {
                parts.push(isEs ? "Al día" : "All clear");
            }

            const detail = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
            lines.push(`${idx + 1}. ${row.playerName}${detail}`);
        });

        if (rowFilter === "all" && activeChestSilver > 0) {
            lines.push(
                `${isEs ? "Total estimado" : "Estimated total"}: ${formatSilver(activeChestSilver, language)} ${currency}`,
            );
        }

        await copySummary(lines);
    }

    function openSplit(fromParty: boolean, initialReview = false) {
        if (fromParty && example) {
            const chest = exampleChest(language, example);
            setSplit({
                names: chest.members.map(member => member.player_name),
                chest: { ...chest, initialReview },
                silver: example.silver,
                missing: [],
            });
            return;
        }
        // Freeze the handoff so later pickups or departures cannot edit an open split.
        const names =
            fromParty || partyMembers.length
                ? partyMembers.map(member => member.player_name)
                : playerRows.map(row => row.playerName);
        setSplit({
            names,
            chest: {
                initialReview,
                members: partyMembers,
                zone: activeZone,
                feed: pricedFeed,
                activity,
                raw: rawChestLog,
                pages,
                tolerance,
                filter: activeTimeFilter,
                deaths: deathLosses,
                resolutions,
                guild: activeProfile?.members ?? [],
            },
            silver: fromParty ? partySilver : activeChestSilver,
            missing: fromParty
                ? missingPlayersAlert.filter(p => names.some(n => n.toLowerCase() === p.playerName.toLowerCase()))
                : missingPlayersAlert,
        });
    }

    const openOfficerStudio = useCallback(
        (snapshot: ZvzSnapshot, review: boolean, sample: boolean) => {
            if (sample) {
                setSplit(ctaChest(language, snapshot, review));
                return;
            }
            const { members, feed, silver, names } = freezeOfficerLoot(snapshot);
            setSplit({
                names,
                silver,
                missing: [],
                chest: {
                    members,
                    feed,
                    activity: "zvz",
                    raw: "",
                    guild: names,
                    deaths: [],
                    resolutions: [],
                    filter: { period: "session", time: sessionUtcHHMM, first: firstPartyPickup(members, feed) },
                    activeParty: latestParty.current?.live.party_members
                        .filter(m => !m.departed)
                        .map(m => m.player_name),
                    officer: true,
                    objectives: snapshot.chests_opened,
                    initialReview: review,
                    zone: latestParty.current?.live.zone_name ?? sessionRef.current.zoneName,
                    guildName: snapshot.guild_name ?? undefined,
                },
            });
        },
        [sessionUtcHHMM, language, isTauri, isEs, onNotify],
    );

    function handleSplitSaved(record: PingSplitRecord) {
        setPingHistory(prev => {
            const idx = prev.findIndex(item => item.id === record.id);
            if (idx >= 0) {
                const next = [...prev];
                next[idx] = record;
                return next;
            }
            return [record, ...prev];
        });
    }

    async function handleCopyPingText(record: PingSplitRecord) {
        const receiptText = formatReceiptDiscordText(pingRecordToCardData(record), language);
        const ok = await copyToClipboard(receiptText);
        if (!ok) return;
        onNotify(t.copied);
        setCopiedPingId(record.id);
        setTimeout(() => {
            setCopiedPingId(curr => (curr === record.id ? null : curr));
        }, 1800);
    }

    async function handleDeletePing(id: string) {
        try {
            await api.deletePingSplit(id);
        } catch {
            /* ignore outside Tauri */
        }
        setPingHistory(prev => prev.filter(item => item.id !== id));
        if (viewingPing?.id === id) {
            setViewingId(null);
        }
        onNotify(isEs ? "Pago eliminado." : "Payout deleted.");
    }

    const activeZone = liveCombatLoot?.zone_name ?? session.zoneName;
    const inParty = !!liveCombatLoot?.party_members.length;
    const allowExample =
        (!isTauri || import.meta.env.DEV) &&
        !isSessionActive &&
        !sessionHasData &&
        !liveCombatLoot?.connected &&
        !inParty &&
        !rawChestLog;
    useEffect(() => {
        if ((!isTauri && !import.meta.env.DEV) || !allowExample) return;
        const dev = window as Window & { __enduranceStressTest?: (players?: number, count?: number) => void };
        let timer: ReturnType<typeof setInterval> | undefined;
        dev.__enduranceStressTest = (players = 80, count = 2000) => {
            if (![14, 80].includes(players) || !Number.isInteger(count) || count < 1 || count > 10000) {
                throw new RangeError("Expected 14 or 80 players and 1–10000 drops");
            }
            clearInterval(timer);
            setSubTab("party");
            let tick = 1;
            setExample(stressParty(players, Math.min(100, count), tick));
            if (count <= 100) return;
            timer = setInterval(() => {
                const size = Math.min(++tick * 100, count);
                const frame = stressParty(players, size, tick);
                setExample(previous => (previous?.feed[0]?.id.startsWith("stress-") ? frame : previous));
                if (size === count) clearInterval(timer);
            }, 250);
        };
        return () => {
            clearInterval(timer);
            delete dev.__enduranceStressTest;
        };
    }, [allowExample, isTauri]);

    const zvz = subTab === "zvz";
    const pvp = zvz || ["zvz", "ganking", "castles"].includes(activity);
    const metrics = {
        language,
        rows: partyRows,
        silver: partySilver,
        zone: activeZone,
        feed: pricedFeed,
        elapsedMs: liveCombatLoot?.combat_elapsed_ms ?? 0,
        session: {
            active: isSessionActive,
            elapsed: effectiveElapsedMs,
            fame: session.totalFame,
            rate:
                effectiveElapsedMs === session.elapsedMs && session.famePerHour != null
                    ? session.famePerHour
                    : computeHourlyRate(session.totalFame, effectiveElapsedMs),
        },
        pvp: pvp
            ? {
                  server: server ?? playerSnapshot?.server ?? activeProfile?.server,
                  guild: activeProfile?.guild_id || playerSnapshot?.guild_id,
                  player: playerSnapshot?.player_id,
                  since: (zvz ? null : liveCombatLoot?.party_started_at_ms) ?? session.startedAt,
                  zvz,
              }
            : undefined,
    };
    const profileMismatch = session.profileMismatch ?? listenerStatus?.profile_mismatch ?? null;

    async function handleSwitchDetectedProfile() {
        if (!profileMismatch || resolvingMismatch) return;
        setResolvingMismatch(true);
        try {
            const targetServer = profileMismatch.detectedServer ?? profileMismatch.activeServer;
            const detectedName = profileMismatch.detectedPlayerName ?? null;
            const targetLabel = detectedName ?? serverLabel(targetServer, language);
            if (onSwitchToDetectedProfile) {
                const switched = await onSwitchToDetectedProfile(targetServer, detectedName);
                if (switched) {
                    onNotify(t.captureMismatchSwitched.replace("{target}", targetLabel));
                    return;
                }
            }
            const snap = await api.adoptDetectedCapture();
            handleSessionEnded(snap);
            onNotify(t.captureMismatchSeparated.replace("{target}", targetLabel));
        } catch (err) {
            onNotify(String(err));
        } finally {
            setResolvingMismatch(false);
        }
    }

    async function handleStartSeparateDetectedSession() {
        if (!profileMismatch || resolvingMismatch) return;
        setResolvingMismatch(true);
        try {
            const targetServer = profileMismatch.detectedServer ?? profileMismatch.activeServer;
            const targetLabel = profileMismatch.detectedPlayerName ?? serverLabel(targetServer, language);
            const snap = await api.adoptDetectedCapture();
            handleSessionEnded(snap);
            onNotify(t.captureMismatchSeparated.replace("{target}", targetLabel));
        } catch (err) {
            onNotify(String(err));
        } finally {
            setResolvingMismatch(false);
        }
    }

    function renderLiveStatusCluster(showSessionReset: boolean) {
        return (
            <div className="flex flex-wrap items-center gap-3">
                {!showSessionReset && (
                    <>
                        {detail && (
                            <button
                                type="button"
                                className="wl-btn-secondary flex items-center gap-1 rounded-md px-3 py-1.5 text-xs"
                                onClick={() => setDetail(null)}
                            >
                                <ChevronLeft size={14} />
                                {isEs ? "Volver al grupo" : "Back to party"}
                            </button>
                        )}
                        {inParty && detail && (
                            <button
                                type="button"
                                className="wl-pearl-action flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                                onClick={() => openSplit(true)}
                            >
                                <Coins size={14} />
                                {isEs ? "Repartir Loot" : "Split loot"}
                            </button>
                        )}
                        {inParty && !detail && (
                            <button
                                type="button"
                                onClick={() => void copyLiveSummary()}
                                className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white"
                            >
                                {copiedSummary ? <Check size={14} /> : <Copy size={14} />}
                                {isEs ? "Copiar resumen" : "Copy summary"}
                            </button>
                        )}
                        {chestPreview && detail !== "audit" && (
                            <button
                                type="button"
                                className="flex items-center gap-1.5 text-xs text-zinc-300 hover:text-white"
                                onClick={() => setDetail("audit")}
                            >
                                <Eye size={14} />
                                {isEs ? "Revisar cofre" : "Review chest"}
                            </button>
                        )}
                        {detail !== "history" && (
                            <button
                                type="button"
                                className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white"
                                onClick={() => setDetail("history")}
                            >
                                <History size={14} />
                                {isEs ? "Historial" : "History"}
                            </button>
                        )}
                        {(inParty || chestPreview) && (
                            <EndSessionButton
                                session={personalLoot.personal}
                                elapsedMs={effectiveElapsedMs}
                                language={language}
                                clearAudit
                                onNotify={onNotify}
                                onEnded={snap => {
                                    handleSessionEnded(snap);
                                    handleClearContent();
                                }}
                            />
                        )}
                    </>
                )}

                {(listenerStatus || isSessionActive) && (showSessionReset || inParty || detail) && (
                    <>
                        {(needsPermission && onOpenSettings) || (isListenerDisabled && subTab === "zvz") ? (
                            <button
                                type="button"
                                onClick={needsPermission ? onOpenSettings : handleEnableLiveDetection}
                                disabled={enablingCapture}
                                className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-3 py-1 text-[12px]"
                            >
                                <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" />
                                <span>{detectionAction}</span>
                            </button>
                        ) : (
                            <span
                                className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-[12px] font-medium ${
                                    isSessionActive
                                        ? "border-white/30 bg-white/10 text-zinc-100"
                                        : "border-white/[0.08] bg-[rgba(16,20,30,0.22)] text-zinc-400"
                                }`}
                            >
                                <span
                                    className={`inline-flex h-2 w-2 rounded-full ${
                                        isSessionActive
                                            ? "bg-zinc-100 ring-2 ring-white/15"
                                            : isListenerDisabled
                                              ? "bg-zinc-600"
                                              : "bg-zinc-400"
                                    }`}
                                />
                                <span>
                                    {isSessionActive
                                        ? t.homeInMatch
                                        : needsPermission
                                          ? detectionAction
                                          : isListenerDisabled
                                            ? t.homeDetectionPaused
                                            : t.homeWaitingAlbion}
                                </span>
                            </span>
                        )}
                    </>
                )}
                {subTab === "zvz" && (
                    <button
                        type="button"
                        className="flex items-center gap-1.5 text-xs text-zinc-300 hover:text-white"
                        onClick={() => setDetail(detail ? null : "history")}
                    >
                        <History size={14} /> {detail ? t.combatTabZvz : t.officerHistory}
                    </button>
                )}
                {showSessionReset && (sessionHasData || subTab === "zvz") && (
                    <EndSessionButton
                        session={personalLoot.personal}
                        elapsedMs={effectiveElapsedMs}
                        language={language}
                        onEnded={handleSessionEnded}
                        onNotify={onNotify}
                    />
                )}
            </div>
        );
    }

    function renderStandby() {
        return (
            <div
                aria-hidden={studioOpen || undefined}
                className={`grid min-h-0 flex-1 grid-cols-[minmax(0,1.45fr)_minmax(380px,0.85fr)] gap-5 pt-5 motion-safe:transition-opacity motion-safe:duration-300 ${
                    studioOpen ? "pointer-events-none opacity-0" : "opacity-100"
                }`}
            >
                <section className="endurance-glass relative flex flex-col justify-end overflow-hidden rounded-2xl p-[clamp(24px,3vw,60px)]">
                    {!studioOpen && (
                        <div className="absolute inset-px overflow-hidden rounded-[inherit] opacity-80 saturate-50">
                            <EmptyStateArt src="/assets/banners/wallpaper-crystal-league.jpg" />
                        </div>
                    )}
                    <div className="absolute inset-0 bg-linear-to-b from-violet-950/10 via-zinc-950/15 to-[#0d0c12]/95" />
                    <div className="relative">
                        <Users size={30} strokeWidth={1.5} className="mb-4 text-zinc-300" />
                        <h2 className="font-display tracking-tight text-[clamp(26px,2.25vw,40px)] font-semibold leading-tight">
                            {isEs ? "Esperando grupo en Albion" : "Waiting for a party in Albion"}
                        </h2>
                        <p className="mt-3 text-[13px] text-zinc-400 2xl:text-[15px]">
                            {needsNpcap
                                ? isEs
                                    ? "Instala Npcap para ver el combate y el botín en vivo."
                                    : "Install Npcap to track live combat and loot."
                                : isEs
                                  ? "Al unirte, verás el daño, la curación y el botín de cada jugador."
                                  : "Join a party to track each player’s damage, healing and loot."}
                        </p>
                        <div className="mt-5 flex flex-wrap items-center gap-3">
                            {allowExample && (
                                <button
                                    type="button"
                                    onClick={() => setExample(createZvZParty())}
                                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                                >
                                    <Users size={15} />
                                    {t.roamingSample}
                                </button>
                            )}
                            {(isListenerDisabled || needsPermission) && (
                                <button
                                    type="button"
                                    disabled={enablingCapture}
                                    onClick={() => void handleEnableLiveDetection()}
                                    className="wl-btn-secondary rounded-lg px-4 py-2 text-[13px]"
                                >
                                    {detectionAction}
                                </button>
                            )}
                        </div>
                    </div>
                </section>
                {renderChestControls(true)}
            </div>
        );
    }

    function renderChestControls(expanded: boolean) {
        const field = "flex min-w-0 flex-col gap-2 text-xs font-medium text-zinc-400";
        const height = expanded ? "h-11 2xl:h-12" : "h-9";
        const pasteLabel = isEs ? "Pegar cofre" : "Paste chest";
        return (
            <section
                className={
                    expanded
                        ? "endurance-glass flex flex-col justify-center gap-7 rounded-2xl px-6 py-5 2xl:px-10"
                        : "flex shrink-0 items-center gap-3 pt-4"
                }
            >
                {expanded && (
                    <div className="space-y-2">
                        <h2 className="font-display tracking-tight text-[clamp(22px,1.7vw,32px)] font-semibold leading-tight">
                            {isEs ? "Reparto manual" : "Manual loot split"}
                        </h2>
                        <p className="mt-2 text-[13px] text-zinc-400 2xl:text-sm">
                            {isEs
                                ? "Elige la actividad y la hora. Podrás añadir participantes y revisar el cofre en el reparto."
                                : "Choose the activity and start time. You can add players and review the chest in the split."}
                        </p>
                    </div>
                )}
                <div
                    className={
                        expanded
                            ? "grid grid-cols-[1fr_auto] gap-5 2xl:gap-y-7"
                            : "flex min-w-0 flex-1 items-center gap-3"
                    }
                >
                    <div className={field}>
                        {expanded && <span>{isEs ? "Actividad" : "Activity"}</span>}
                        <GlassSelect<ActivityProfile>
                            label={isEs ? "Actividad" : "Activity"}
                            value={activity}
                            onChange={val => setActivity(val)}
                            options={ACTIVITIES.map(act => ({
                                value: act,
                                label: activityLabel(act, language),
                            }))}
                            className={expanded ? "min-h-11 2xl:min-h-12" : "min-h-9 py-1"}
                        />
                    </div>
                    <div className={field}>
                        {expanded && (isEs ? "Hora de inicio (UTC)" : "Start time (UTC)")}
                        <div
                            className={`flex items-center rounded-lg border border-white/[0.08] bg-[rgba(16,20,30,0.22)] text-zinc-300 ${height}`}
                        >
                            <button
                                type="button"
                                className="h-full px-2 hover:text-white"
                                aria-label="-1h UTC"
                                onClick={() => applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, -1))}
                            >
                                <ChevronLeft size={14} />
                            </button>
                            <input
                                aria-label={isEs ? "Hora UTC" : "UTC time"}
                                type="time"
                                value={sessionUtcHHMM}
                                onChange={e => applySessionUtcHour(e.target.value)}
                                className="w-[100px] px-1 text-[13px] font-semibold"
                            />
                            {!expanded && <span className="text-[11px] text-zinc-400">UTC</span>}
                            <button
                                type="button"
                                className="h-full px-2 hover:text-white"
                                aria-label="+1h UTC"
                                onClick={() => applySessionUtcHour(shiftUtcHHMM(sessionUtcHHMM, 1))}
                            >
                                <ChevronRight size={14} />
                            </button>
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-3 text-[13px]">
                    {detail === "audit" && chestPreview && (
                        <div
                            className={`flex items-stretch rounded-lg border border-white/[0.08] bg-white/[0.05] ${height}`}
                        >
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleQuickPasteChest()}
                                className="flex flex-1 items-center justify-center gap-2 rounded-l-lg px-3 font-semibold whitespace-nowrap hover:bg-white/[0.05] disabled:opacity-50"
                            >
                                <ClipboardPaste size={15} />
                                {pasteLabel}
                                <kbd className="rounded border border-white/10 bg-[rgba(16,20,30,0.26)] px-1.5 py-0.5 font-sans text-[11px] font-medium text-zinc-400">
                                    Ctrl+V
                                </kbd>
                            </button>
                            <button
                                type="button"
                                onClick={openChestModal}
                                title={isEs ? "Editar cofre y periodo UTC" : "Edit chest and UTC window"}
                                className="rounded-r-lg border-l border-white/[0.08] px-2.5 text-zinc-400 hover:text-white"
                            >
                                <Clock size={15} />
                            </button>
                        </div>
                    )}
                    {(expanded || chestPreview) && (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => openSplit(false)}
                            className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 whitespace-nowrap ${height} ${expanded ? "wl-pearl-action flex-1" : "wl-btn-secondary"}`}
                        >
                            <Coins size={16} />
                            {expanded
                                ? isEs
                                    ? "Repartir Loot"
                                    : "Split loot"
                                : isEs
                                  ? "Repartir cofre"
                                  : "Split chest"}
                        </button>
                    )}
                </div>
            </section>
        );
    }

    function renderChestAudit() {
        return (
            <div className="relative flex flex-1 flex-col">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="text-[15px] font-semibold text-zinc-100">
                            {isEs ? "Revisión del cofre" : "Chest audit"}
                        </h3>
                        <span>
                            {isEs ? "Páginas pegadas: " : "Pages pasted: "}
                            {pages}
                        </span>
                        <label className="flex items-center gap-2 text-xs">
                            {isEs ? "Tolerancia" : "Tolerance"}
                            <select className="rounded bg-zinc-900 p-1" value={tolerance}
                                onChange={event => setTolerance(Number(event.target.value))}>
                                <option value={60}>±1 min</option>
                                <option value={90}>±90 s</option>
                                <option value={120}>±2 min</option>
                            </select>
                        </label>
                        {auditReport?.matched && <span className="text-xs">
                            {isEs ? "En ventana" : "In window"} · {auditReport.matched.temporal}
                            {" · "}Residual · {auditReport.matched.residual}
                        </span>}
                        <button type="button" onClick={handleClearContent}>
                            {isEs ? "Limpiar registro" : "Clear log"}
                        </button>
                        <span className="font-display text-sm text-zinc-100">
                            {formatSilver(activeChestSilver, language)} {isEs ? "plata" : "silver"}
                        </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {playerRows.length > 0 && (
                            <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[rgba(16,20,30,0.22)] p-0.5">
                                {(
                                    [
                                        ["all", `${t.statusAll} (${playerRows.length})`],
                                        [
                                            "missing",
                                            `${t.pendingOnly} (${playerRows.filter(row => row.hasIssue).length})`,
                                        ],
                                        ["clear", `${isEs ? "Entregados" : "Delivered"} · ${deliveredRows.length}`],
                                    ] as const
                                ).map(([key, label]) => (
                                    <button
                                        key={key}
                                        type="button"
                                        onClick={() => setRowFilter(key)}
                                        className={`relative endurance-sunlight-hover tabular-nums rounded-md px-2.5 py-1 text-[12px] font-semibold ${
                                            rowFilter === key
                                                ? "endurance-sunlight-active text-zinc-50"
                                                : "text-zinc-300 hover:text-zinc-50"
                                        }`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        )}

                        <button
                            type="button"
                            disabled={visibleRows.length === 0}
                            onClick={() => void handleCopyPartySummary()}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                                copiedSummary
                                    ? "border-white/35 bg-white/12 text-zinc-100"
                                    : "border-white/[0.08] bg-white/[0.05] text-zinc-200 hover:border-white/[0.14] hover:bg-white/[0.1] hover:text-white"
                            }`}
                        >
                            {copiedSummary ? (
                                <>
                                    <Check className="h-3.5 w-3.5" />
                                    <span>{isEs ? "Copiado" : "Copied"}</span>
                                </>
                            ) : (
                                <>
                                    <Copy className="h-3.5 w-3.5 text-zinc-400" />
                                    <span>{isEs ? "Copiar resumen" : "Copy summary"}</span>
                                </>
                            )}
                        </button>
                    </div>
                </div>

                {chestPreview?.entries.length === 0 && (
                    <p role="status" className="p-5 text-sm text-zinc-300">
                        {isEs
                            ? "Sin movimientos válidos. Revisa el registro y la ventana UTC."
                            : "No valid movements. Check the log and UTC window."}
                    </p>
                )}
                <PersonalLootTotals totals={auditReport?.nontradable_by_player} language={language} />
                {withdrawals.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-crimson/28 bg-crimson/10 px-5 py-2.5 text-[12.5px] text-zinc-200">
                        <div className="flex items-center gap-2 font-semibold text-crimson">
                            <ShieldAlert className="h-4 w-4 shrink-0" />
                            <span>{t.suspiciousWithdrawalsTitle}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {withdrawals.map((w, idx) => (
                                <span
                                    key={`${w.player_name}-${w.item_name}-${idx}`}
                                    className="tabular-nums rounded-md border border-crimson/30 bg-slate-950/40 px-2 py-0.5 text-[12px] text-zinc-100"
                                >
                                    <strong className="text-crimson">{w.player_name}</strong> ·{" "}
                                    {formatLootName(w.item_name, w.enchantment)} (-
                                    {w.net_withdrawn})
                                </span>
                            ))}
                        </div>
                    </div>
                )}

                {playerRows.length > 0 && (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-[13px]">
                            <thead>
                                <tr className="border-b border-white/[0.09] bg-white/[0.025] text-[12px] font-medium text-zinc-300">
                                    <th className="py-2.5 pr-3 pl-5">{t.colPlayer}</th>
                                    <th className="px-3 py-2.5">{isEs ? "Botín" : t.colLooted}</th>
                                    <th className="px-3 py-2.5">{t.colDeposited}</th>
                                    <th className="py-2.5 pr-5 pl-3">{t.colMissing}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.07]">
                                {visibleRows.map(row => {
                                    return (
                                        <tr
                                            key={row.playerName}
                                            className={`align-top ${
                                                row.hasIssue
                                                    ? "bg-crimson/[0.06] hover:bg-crimson/[0.1]"
                                                    : "hover:bg-white/[0.025]"
                                            }`}
                                        >
                                            <td className="py-3 pr-3 pl-5 font-semibold">{row.playerName}
                                                <div className="text-xs text-zinc-300">{deliveryLabel([...row.lootedItems, ...row.depositedItems.filter(i => !i.quantity_looted)], isEs)}</div>
                                            </td>
                                            <td className="px-3 py-3">
                                                {row.lootedItems.length === 0 ? (
                                                    <span className="text-[12.5px] text-zinc-400">—</span>
                                                ) : (
                                                    <div className="flex max-w-[380px] flex-wrap gap-1.5">
                                                        {row.lootedItems.map(item => (
                                                            <div
                                                                key={`loot-${item.item_key}-${item.player_name}`}
                                                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/5 py-0.5 pr-2 pl-1 text-[12px]"
                                                            >
                                                                <AlbionItemIcon
                                                                    itemId={resolveIconForItem(item)}
                                                                    size={22}
                                                                    alt={item.item_name}
                                                                />
                                                                <span className="max-w-[140px] truncate font-medium text-zinc-50">
                                                                    {cleanLootName(item.item_name)}
                                                                </span>
                                                                <span className="tabular-nums text-[11.5px] font-semibold text-zinc-300">
                                                                    {deliveryLabel([item], isEs) || "×" + item.quantity_looted}
                                                                </span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </td>

                                            <td className="px-3 py-3">
                                                {row.depositedItems.length === 0 ? (
                                                    <span className="text-[12.5px] text-zinc-400">—</span>
                                                ) : (
                                                    <div className="flex max-w-[380px] flex-wrap gap-1.5">
                                                        {row.depositedItems.map(item => (
                                                            <div
                                                                key={`dep-${item.item_key}-${item.player_name}`}
                                                                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/5 py-0.5 pr-2 pl-1 text-[12px]"
                                                            >
                                                                <AlbionItemIcon
                                                                    itemId={resolveIconForItem(item)}
                                                                    size={22}
                                                                    alt={item.item_name}
                                                                />
                                                                <span className="max-w-[140px] truncate font-medium text-zinc-100">
                                                                    {cleanLootName(item.item_name)}
                                                                </span>
                                                                <span className="tabular-nums text-[11.5px] font-semibold text-zinc-300">
                                                                    ×{item.quantity_deposited}
                                                                </span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </td>

                                            <td className="py-3 pr-5 pl-3">
                                                {!row.hasIssue ? (
                                                    <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.09] bg-white/[0.04] px-2 py-1 text-[12px] font-medium text-zinc-300">
                                                        <CheckCircle2 className="h-3.5 w-3.5 text-zinc-100" />
                                                        <span>{t.allClearLabel}</span>
                                                    </span>
                                                ) : (
                                                    <div className="space-y-1.5">
                                                        {row.missingItems.map(item => (
                                                            <div
                                                                key={`miss-${item.item_key}-${item.player_name}`}
                                                                className="flex items-center justify-between gap-2 rounded-lg border border-crimson/35 bg-crimson/10 py-1 pr-2 pl-1.5"
                                                            >
                                                                <div className="flex min-w-0 items-center gap-2">
                                                                    <AlbionItemIcon
                                                                        itemId={resolveIconForItem(item)}
                                                                        size={24}
                                                                        alt={item.item_name}
                                                                    />
                                                                    <div className="min-w-0">
                                                                        <div className="truncate text-[12.5px] font-semibold text-zinc-50">
                                                                            {formatLootName(
                                                                                item.item_name,
                                                                                item.enchantment,
                                                                            )}
                                                                        </div>
                                                                        <div className="tabular-nums text-[11.5px] font-semibold text-crimson">
                                                                            {isEs ? "Falta" : "Missing"} ×
                                                                            {item.quantity_missing}
                                                                            {item.estimated_missing_value > 0
                                                                                ? ` · ${formatCompactSilver(item.estimated_missing_value, language)}`
                                                                                : ""}
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                <div className="flex shrink-0 items-center gap-1">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => void handleResolveItem(item)}
                                                                        title={
                                                                            isEs
                                                                                ? "Marcar como devuelto"
                                                                                : "Mark as returned"
                                                                        }
                                                                        className="rounded-md border border-white/30 bg-white/12 p-1 text-zinc-100 hover:bg-white/22"
                                                                    >
                                                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => void handleMarkLostOnDeath(item)}
                                                                        title={
                                                                            isEs ? "Perdido al morir" : "Lost on death"
                                                                        }
                                                                        className="rounded-md border border-white/[0.14] bg-black/35 p-1 text-zinc-300 hover:text-zinc-50"
                                                                    >
                                                                        <Skull className="h-3.5 w-3.5" />
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        ))}

                                                        {row.withdrawals.map((w, idx) => (
                                                            <div
                                                                key={`wd-${w.item_name}-${idx}`}
                                                                className="inline-flex items-center gap-1.5 rounded-md border border-crimson/35 bg-crimson/10 px-2.5 py-1 text-[12px] font-semibold text-crimson"
                                                            >
                                                                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-crimson" />
                                                                <span className="tabular-nums">
                                                                    {isEs ? "Retiró" : "Withdrew"} ×{w.net_withdrawn}{" "}
                                                                    {formatLootName(w.item_name, w.enchantment)}
                                                                </span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        );
    }

    function renderPartyHistoryCard() {
        return (
            <div className="flex min-h-0 flex-1 flex-col gap-4">
                <div className="endurance-glass shrink-0 space-y-3 rounded-2xl p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <History className="h-4 w-4 text-zinc-400" />
                            <h3 className="font-display text-xl font-semibold tracking-tight text-white">
                                {isEs ? "Historial de pagos" : "Payout History"}
                            </h3>
                        </div>
                        <span className="tabular-nums text-[12px] font-medium text-zinc-400">
                            {filteredPings.length}{" "}
                            {filteredPings.length === 1 ? (isEs ? "pago" : "payout") : isEs ? "pagos" : "payouts"} ·{" "}
                            <span className="font-semibold text-zinc-100">
                                {formatCompactSilver(totalFilteredPingSilver, language)} {isEs ? "plata" : "silver"}
                            </span>
                        </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                        {(["all", ...ACTIVITIES] as const).map(filter => (
                            <button
                                key={filter}
                                type="button"
                                aria-pressed={pingFilter === filter}
                                onClick={() => setPingFilter(filter)}
                                className={`endurance-press relative endurance-sunlight-hover rounded-full px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:text-white aria-pressed:text-zinc-50 ${pingFilter === filter ? "endurance-sunlight-active" : ""}`}
                            >
                                {filter === "all" ? (isEs ? "Todos" : "All") : activityLabel(filter, language)}
                            </button>
                        ))}
                    </div>
                </div>

                {filteredPings.length === 0 ? (
                    <InlineEmptyState
                        className="endurance-glass min-h-32 justify-center! rounded-2xl"
                        message={
                            pingHistory.length === 0
                                ? isEs
                                    ? "Sin repartos guardados todavía."
                                    : "No saved splits yet."
                                : isEs
                                  ? "Sin pagos para este tipo de contenido."
                                  : "No payouts for this activity type."
                        }
                    />
                ) : (
                    <div className="grid min-h-0 content-start gap-3 overflow-y-auto pr-1 pb-4 motion-safe:scroll-smooth xl:grid-cols-2">
                        {filteredPings.map(ping => {
                            const receipt = pingRecordToCardData(ping);
                            const bank = isGuildDeposit(receipt);
                            const extraParts: string[] = [];
                            if (ping.caller_silver > 0) {
                                extraParts.push(
                                    `Caller ${ping.caller_pct ? ping.caller_pct + "%" : ""} (${formatCompactSilver(ping.caller_silver, language)})`,
                                );
                            }
                            if (ping.scout_count > 0 && ping.scouts_total_silver > 0) {
                                extraParts.push(
                                    `${ping.scout_count} ${ping.scout_count === 1 ? "scout" : "scouts"} (${formatCompactSilver(ping.scouts_total_silver, language)} total)`,
                                );
                            }

                            if (ping.bank_repair_silver > 0) {
                                extraParts.push(
                                    `${isEs ? "Reparación" : "Repair"} −${formatCompactSilver(ping.bank_repair_silver, language)}`,
                                );
                            }
                            const activityName = activityLabel(ping.activity_type, language);
                            const title = ping.title || activityName;
                            return (
                                <article
                                    key={ping.id}
                                    className="endurance-glass flex min-w-0 flex-col gap-4 rounded-2xl p-5"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <h3
                                                className="font-display truncate text-lg font-semibold tracking-tight text-white tabular-nums"
                                                title={title}
                                            >
                                                {title}
                                            </h3>
                                            <div className="mt-1 text-xs text-zinc-400">
                                                {!title.startsWith(activityName) && `${activityName} · `}
                                                <time className="font-display text-base font-semibold text-zinc-100 tabular-nums">
                                                    {formatRecordedClock(ping.utc_stamp)}
                                                </time>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => setViewingId(ping.id)}
                                                title={isEs ? "Ver comprobante" : "View receipt"}
                                                aria-label={isEs ? "Ver comprobante" : "View receipt"}
                                                className="rounded-md p-2 text-zinc-400 hover:bg-white/[0.06] hover:text-white"
                                            >
                                                <Eye className="size-4" />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleCopyPingText(ping)}
                                                title={t.copyTextBtn}
                                                aria-label={t.copyTextBtn}
                                                className={`rounded-md p-2 ${
                                                    copiedPingId === ping.id
                                                        ? "bg-white/[0.10] text-zinc-50"
                                                        : "text-zinc-400 hover:bg-white/[0.06] hover:text-white"
                                                }`}
                                            >
                                                {copiedPingId === ping.id ? (
                                                    <Check className="size-4" />
                                                ) : (
                                                    <Copy className="size-4" />
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleDeletePing(ping.id)}
                                                title={isEs ? "Eliminar" : "Delete"}
                                                aria-label={isEs ? "Eliminar" : "Delete"}
                                                className="rounded-md p-2 text-zinc-400 hover:bg-white/[0.06] hover:text-white"
                                            >
                                                <Trash2 className="size-4" />
                                            </button>
                                        </div>
                                    </div>

                                    <div className="mt-auto flex flex-wrap items-end justify-between gap-3">
                                        <div className="min-w-0 flex-1 space-y-1.5">
                                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-zinc-400">
                                                <span className="inline-flex items-center gap-1.5">
                                                    <Users size={15} aria-hidden />
                                                    <span className="sr-only">
                                                        {isEs ? "Participantes" : "Participants"}
                                                    </span>
                                                    <span className="font-medium text-zinc-200">
                                                        {ping.participants_count}
                                                    </span>
                                                </span>
                                                <span>
                                                    {isEs ? "Cofre neto" : "Net chest"}{" "}
                                                    <strong className="font-semibold text-zinc-100">
                                                        {formatCompactSilver(
                                                            bank ? ping.net_chest_silver : ping.distributable_silver,
                                                            language,
                                                        )}
                                                    </strong>
                                                </span>
                                            </div>
                                            {!!extraParts.length && (
                                                <p className="text-xs text-zinc-400">{extraParts.join(" · ")}</p>
                                            )}
                                        </div>
                                        <dl className="shrink-0 text-right">
                                            <dt className="text-xs text-zinc-400">
                                                {bank ? t.guildDeposit : isEs ? "Pago base" : "Base pay"}
                                            </dt>
                                            <dd className="font-display mt-1 text-2xl leading-none font-bold text-white tabular-nums 2xl:text-3xl">
                                                {formatSilver(
                                                    bank ? (receipt.guildTax ?? 0) : ping.per_person_silver,
                                                    language,
                                                )}
                                            </dd>
                                        </dl>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="combat-loot tabular-nums flex h-[calc(100vh-106px)] min-h-[460px] flex-col">
            {!isTauri && (
                <div className="endurance-glass mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.10] px-4 py-3">
                    <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-white">
                            {isEs
                                ? "Captura en tiempo real solo en la app de escritorio"
                                : "Live capture is available in the desktop app"}
                        </p>
                        <p className="mt-0.5 text-[12px] text-zinc-400">
                            {isEs
                                ? "Prueba los ejemplos interactivos mientras tanto."
                                : "Try the interactive examples in the meantime."}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {allowExample && (
                            <>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSubTab("party");
                                        setDetail(null);
                                        setExample(createZvZParty());
                                    }}
                                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-3 py-2 text-[12px]"
                                >
                                    <Users size={14} />
                                    {isEs ? "Ejemplo Roaming 12 jug." : "Roaming sample · 12 players"}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setExample(null);
                                        setDetail(null);
                                        setSubTab("zvz");
                                        setCtaDemoNonce(value => value + 1);
                                    }}
                                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-3 py-2 text-[12px]"
                                >
                                    <Users size={14} />
                                    {isEs ? "Ejemplo CTA 80 jug." : "CTA sample · 80 players"}
                                </button>
                            </>
                        )}
                        <a
                            href={DESKTOP_RELEASES_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.15] bg-white/[0.08] px-3 py-2 text-[12px] font-semibold text-white hover:bg-white/[0.14]"
                        >
                            <Download size={14} />
                            {isEs ? "Descargar app" : "Download app"}
                        </a>
                    </div>
                </div>
            )}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
                <nav
                    aria-label={t.combatNav}
                    className="endurance-glass relative isolate grid min-w-[300px] grid-cols-3 items-center rounded-full p-1"
                >
                    <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-full border border-white/15 bg-white/[0.10] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] motion-safe:transition-transform motion-safe:duration-[360ms] motion-safe:ease-[var(--wl-ease)]"
                        style={{ transform: `translate3d(${subTabIndex * 100}%, 0, 0)` }}
                    />
                    {(
                        [
                            { id: "solo", label: t.combatTabSolo },
                            { id: "party", label: t.combatTabParty },
                            { id: "zvz", label: t.combatTabZvz },
                        ] as const
                    ).map(({ id, label }) => (
                        <button
                            key={id}
                            type="button"
                            aria-pressed={subTab === id}
                            onClick={() => {
                                if (id !== "party") setExample(null);
                                setSubTab(id);
                                setDetail(null);
                            }}
                            className="endurance-press relative z-10 flex items-center justify-center gap-2 rounded-full px-5 py-2 text-[13px] font-semibold whitespace-nowrap text-slate-300 motion-safe:transition-colors hover:text-white aria-pressed:text-white xl:px-6"
                        >
                            {label}
                            {id === "party" && partyCount > 0 && (
                                <span className="text-xs text-zinc-200">{partyCount}</span>
                            )}
                        </button>
                    ))}
                </nav>
                {example ? (
                    <button
                        type="button"
                        onClick={() => setExample(null)}
                        className="endurance-press inline-flex items-center gap-1.5 rounded-full border border-white/[0.16] bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-white/[0.24] hover:bg-white/[0.12] hover:text-white"
                    >
                        <X size={14} /> {isEs ? "Salir de ejemplo" : "Exit example"}
                    </button>
                ) : (
                    renderLiveStatusCluster(subTab !== "party")
                )}
            </div>

            {profileMismatch && (
                <div
                    role="status"
                    className="endurance-glass mt-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/25 bg-amber-400/[0.07] px-4 py-2.5 text-[13px] text-zinc-100"
                >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" aria-hidden />
                        <p className="min-w-0 leading-snug text-zinc-200">
                            {t.captureMismatchBanner
                                .replace("{name}", profileMismatch.detectedPlayerName || t.captureMismatchUnknownPlayer)
                                .replace(
                                    "{server}",
                                    serverLabel(
                                        profileMismatch.detectedServer ?? profileMismatch.activeServer,
                                        language,
                                    ),
                                )
                                .replace(
                                    "{activeProfile}",
                                    profileMismatch.activeProfileName ||
                                        activePlayerName ||
                                        serverLabel(server ?? profileMismatch.activeServer, language),
                                )}
                        </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                            type="button"
                            disabled={resolvingMismatch}
                            onClick={() => void handleSwitchDetectedProfile()}
                            className="wl-pearl-action rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                        >
                            {t.captureMismatchSwitch.replace(
                                "{target}",
                                profileMismatch.detectedPlayerName ||
                                    serverLabel(
                                        profileMismatch.detectedServer ?? profileMismatch.activeServer,
                                        language,
                                    ),
                            )}
                        </button>
                        <button
                            type="button"
                            disabled={resolvingMismatch}
                            onClick={() => void handleStartSeparateDetectedSession()}
                            className="wl-btn-secondary rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                        >
                            {t.captureMismatchSeparate}
                        </button>
                    </div>
                </div>
            )}

            <div key={subTab} className="flex min-h-0 flex-1 flex-col">
                {subTab === "solo" ? (
                    <CombatLootSession session={personalLoot.personal} custody={personalLoot.custody} custodySilver={personalLoot.custodySilver} elapsedMs={effectiveElapsedMs} language={language} />
                ) : example ? (
                    <PartyWorkspace
                        key="example"
                        language={language}
                        {...example}
                        onSplit={review => {
                            openSplit(true, review);
                        }}
                    />
                ) : detail === "history" ? (
                    <div className="mt-4 flex min-h-0 flex-1 flex-col">{renderPartyHistoryCard()}</div>
                ) : subTab === "zvz" ? (
                    zvzFame ? (
                        <>
                            <button className="self-start py-2 text-sm" onClick={() => setZvzFame(false)}>
                                ← {t.combatTabZvz}
                            </button>
                            <PartyWorkspace {...metrics} initialMode="fame" />
                        </>
                    ) : (
                        <ZvzWorkspace
                            language={language}
                            active={!studioOpen}
                            zone={activeZone}
                            allowExample={allowExample}
                            demoNonce={ctaDemoNonce}
                            onFame={() => setZvzFame(true)}
                            onStart={openOfficerStudio}
                        />
                    )
                ) : detail === "audit" && chestPreview ? (
                    <>
                        {renderChestControls(false)}
                        {filterSummary && (
                            <button
                                type="button"
                                className="self-start py-3 text-xs text-zinc-400 hover:text-white"
                                onClick={openChestModal}
                            >
                                {isEs ? "Periodo UTC" : "UTC window"} ·{" "}
                                {activeTimeFilter.period === "all"
                                    ? isEs
                                        ? "Todo"
                                        : "All"
                                    : timePreset === "manual"
                                      ? manualSinceUtc
                                      : auditPeriods.find(([key]) => key === timePreset)?.[isEs ? 1 : 2]}
                                {filterSummary.discarded_entries > 0 &&
                                    ` · ${filterSummary.discarded_entries} ${isEs ? "anteriores ignorados" : "older ignored"}`}
                            </button>
                        )}
                        <div className="min-h-0 overflow-y-auto">
                            <section className="endurance-glass rounded-2xl">{renderChestAudit()}</section>
                        </div>
                    </>
                ) : inParty ? (
                    <>
                        <PartyWorkspace {...metrics} onSplit={review => openSplit(true, review)} />
                        {renderChestControls(false)}
                    </>
                ) : (
                    renderStandby()
                )}
            </div>

            {/* Paste Chest Modal */}
            {chestModalOpen && (
                <div
                    role="dialog"
                    aria-modal="true"
                    className="endurance-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
                >
                    <div className="endurance-glass-elevated w-full max-w-[600px] overflow-hidden rounded-xl">
                        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
                            <div className="flex items-center gap-2">
                                <ClipboardPaste className="h-4 w-4 text-zinc-400" />
                                <span className="text-[14.5px] font-semibold text-zinc-100">
                                    {isEs ? "Pegar cofre" : "Paste chest"} (Ctrl+V)
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={cancelChestModal}
                                className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        <div className="space-y-4 p-5">
                            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-2.5">
                                <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                                    <Clock className="h-3.5 w-3.5 text-zinc-400" />
                                    {isEs ? "Ventana UTC" : "UTC window"}
                                </span>
                                {auditPeriods
                                    .filter(([key]) => key !== "session" || firstPickup !== null)
                                    .map(([key, esLabel, enLabel]) => (
                                        <button
                                            key={key}
                                            type="button"
                                            onClick={() => setTimePreset(key)}
                                            className={`relative endurance-sunlight-hover rounded-md px-2.5 py-1 text-[12px] font-medium ${
                                                activeTimeFilter.period === key
                                                    ? "endurance-sunlight-active font-semibold text-zinc-50"
                                                    : "text-zinc-300 hover:bg-white/[0.07] hover:text-zinc-50"
                                            }`}
                                        >
                                            {isEs ? esLabel : enLabel}
                                        </button>
                                    ))}
                                {timePreset === "manual" && (
                                    <input
                                        type="time"
                                        value={manualSinceUtc}
                                        onChange={e => {
                                            setManualSinceUtc(e.target.value);
                                            if (/^\d{2}:\d{2}$/.test(e.target.value.trim())) {
                                                setSessionUtcHHMM(e.target.value.trim());
                                            }
                                        }}
                                        placeholder="18:00"
                                        className="wl-input tabular-nums ml-1 w-32 rounded-lg px-2.5 py-1 text-[12px]"
                                    />
                                )}
                            </div>

                            <div className="flex items-center justify-between gap-2 text-sm">
                                <span>{isEs ? "Páginas pegadas" : "Pages pasted"} · {pages}</span>
                                {warning && <span role="alert">{warning}</span>}
                                <button type="button" onClick={() => setRawChestLog("")}>
                                    {isEs ? "Limpiar registro" : "Clear log"}
                                </button>
                            </div>
                            <textarea
                                onPaste={event => {
                                    event.preventDefault();
                                    void pastePage(event.clipboardData.getData("text/plain"));
                                }}
                                value={rawChestLog}
                                onChange={e => setRawChestLog(e.target.value)}
                                autoFocus
                                rows={8}
                                placeholder={t.chestLogPlaceholder}
                                className="wl-input code-mono w-full resize-y rounded-lg p-3.5 text-[12.5px] leading-relaxed"
                            />

                            <div className="flex items-center justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={cancelChestModal}
                                    className="wl-btn-secondary rounded-lg px-4 py-2 text-[13px]"
                                >
                                    {isEs ? "Cancelar" : "Cancel"}
                                </button>
                                <button
                                    type="button"
                                    onClick={handleApplyChestModal}
                                    className="wl-btn-primary rounded-lg px-4 py-2 text-[13px]"
                                >
                                    {isEs ? "Aplicar cofre" : "Apply chest"}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {viewingPing && (
                <SavedReceiptModal
                    record={viewingPing}
                    language={language}
                    onSaved={handleSplitSaved}
                    onNotify={onNotify}
                    onClose={() => setViewingId(null)}
                />
            )}

            {/* Live split studio */}
            {split && (
                <LootSplitStudio
                    language={language}
                    server={server ?? playerSnapshot?.server ?? activeProfile?.server}
                    contentTitle={
                        split.chest.sample
                            ? split.chest.officer
                                ? t.ctaSample
                                : t.roamingSample
                            : split.chest.officer
                              ? `${activityLabel(split.chest.activity, language)} · ${sessionUtcHHMM} UTC`
                              : contentTitle
                    }
                    activity={split.chest.activity}
                    initialChestSilver={split.silver}
                    chest={split.chest}
                    guildName={
                        split.chest.sample
                            ? "Valle de Ceniza"
                            : split.chest.guildName ||
                              playerSnapshot?.guild_name ||
                              (activeProfile && (activeProfile.guild_id || activeProfile.id !== "default-guild")
                                  ? activeProfile.name
                                  : undefined)
                    }
                    initialParticipantNames={split.names}
                    missingPlayers={split.missing}
                    onClose={() => setSplit(null)}
                    allowExample={allowExample}
                    onClearSample={
                        split.chest.officer
                            ? undefined
                            : () => {
                                  setExample(null);
                                  setSplit(null);
                              }
                    }
                    onSplitSaved={split.chest.sample ? undefined : handleSplitSaved}
                />
            )}
        </div>
    );
}

function SavedReceiptModal({
    record,
    language,
    onSaved,
    onNotify,
    onClose,
}: {
    record: PingSplitRecord;
    language: Language;
    onSaved: (record: PingSplitRecord) => void;
    onNotify: (message: string) => void;
    onClose: () => void;
}) {
    const es = language === "es";
    const dialog = useRef<HTMLDialogElement>(null);
    const [editing, setEditing] = useState(false);
    const [exporting, setExporting] = useState(false);
    const data = useMemo(() => pingRecordToCardData(record), [record]);

    useLayoutEffect(() => {
        const modal = dialog.current!;
        modal.showModal();
        return () => modal.close();
    }, []);

    return (
        <dialog
            ref={dialog}
            aria-labelledby="saved-receipt-title"
            onCancel={event => {
                event.preventDefault();
                if (!editing) onClose();
            }}
            onClick={event => {
                if (!editing && event.target === event.currentTarget) onClose();
            }}
            className="endurance-modal-dialog fixed inset-0 m-0 flex h-screen max-h-none w-screen max-w-none items-center justify-center border-0 bg-transparent p-4 text-zinc-100"
        >
            <div aria-hidden="true" className="endurance-modal-scrim pointer-events-none fixed inset-0" />
            <div className="endurance-obsidian-shell relative z-10 flex max-h-[92vh] w-[min(640px,92vw)] flex-col overflow-hidden rounded-2xl">
                <header className="flex shrink-0 items-center gap-2 border-b border-white/10 bg-white/[0.03] px-5 py-3">
                    <Coins className="size-4 text-zinc-400" />
                    <h2 id="saved-receipt-title" className="flex-1 text-sm font-semibold">
                        {es ? "Comprobante de reparto" : "Loot split receipt"}
                    </h2>
                    <button
                        type="button"
                        disabled={exporting}
                        onClick={() => setEditing(true)}
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs"
                    >
                        <ImageIcon className="size-3.5" />
                        {es ? "Editar fondo" : "Edit background"}
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={es ? "Cerrar" : "Close"}
                        className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/[0.06] hover:text-white"
                    >
                        <X className="size-4" />
                    </button>
                </header>
                <div className="min-h-0 overflow-y-auto p-5">
                    <SplitSummaryCard data={data} language={language} />
                </div>
                <footer className="shrink-0 border-t border-white/10 px-5 py-3.5">
                    <ReceiptExportActions data={data} language={language} onNotify={onNotify} onBusy={setExporting} />
                </footer>
            </div>
            <ReceiptBannerEditorModal
                open={editing}
                language={language}
                activity={data.activity}
                data={data}
                value={data.background}
                onSave={async background => {
                    const updated = withReceiptBackground(record, background);
                    if (!updated) throw new Error("metadata");
                    await api.savePingSplit(updated);
                    onSaved(updated);
                }}
                onClose={() => setEditing(false)}
            />
        </dialog>
    );
}
