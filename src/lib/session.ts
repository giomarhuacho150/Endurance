import type {
    AlbionServer,
    CombatLootLiveUpdate,
    LanQrStatus,
    ListenerStatusPayload,
    ProfileMismatchInfo,
} from "../types/endurance";
import { isUnlockNotification } from "./albionItems.ts";
import { computeHourlyRate, nonNegative } from "./combatMath.ts";
import { listenInRuntime } from "./webAdapter.ts";
export { computeHourlyRate };

export type ChestRarity = "green" | "blue" | "purple" | "gold";
export type LiveSessionStatus = "waiting" | "active";
export type LiveLootSource = "chest" | "bag" | "pickup";

export interface LiveLootHighlight {
    id: string;
    itemId: string;
    nameEs: string;
    nameEn: string;
    quality: number;
    quantity: number;
    estimatedSilver: number;
    source: LiveLootSource;
    chestRarity?: ChestRarity;
    pickedAtMs?: number;
}

export interface LiveLootBagsSummary {
    bagsOpened: number;
    itemsCount: number;
    runes: number;
    souls: number;
    relics: number;
}

export const spendingCategories = ["repairs", "purchases", "trades", "taxes", "other"] as const;
type Spending = Record<(typeof spendingCategories)[number] | "withheld", number> & {
    tradeReceived?: number;
    saleNet?: number;
    saleTax?: number;
    trade_received?: number;
    sale_net?: number;
    sale_tax?: number;
    autoRespec?: number;
    auto_respec?: number;
};

const contentTypes = [
    "hellgate", "random_dungeon", "corrupted_dungeon", "island", "hideout", "expedition", "arena",
    "knightfall_abbey", "mists", "abyssal_depths", "ancient_lands", "avalon_tunnel", "static_dungeon",
    "open_world",
] as const;
export type SessionContentType = (typeof contentTypes)[number];

interface SilverPickupTotals {
    preTaxFp: number;
    netFp: number;
    clusterTaxFp: number;
    guildTaxFp: number;
    alliancePenaltyFp: number;
    premium: boolean | null;
}

interface ReSpecPoints {
    balanceFp: number | null;
    gainedFp: number;
    paidSilverFp: number;
}

export function sessionEconomy({
    estimatedSilver,
    silverSpent,
    marketMailIncome = 0,
    marketMailSpent = 0,
}: Pick<LiveSessionState, "estimatedSilver" | "silverSpent" | "marketMailIncome" | "marketMailSpent">) {
    // Existing estimates already exclude pickup deductions. Restore them once
    // on the earned side so spending can include the full tax breakdown.
    const earned = estimatedSilver + silverSpent.withheld + marketMailIncome;
    const spent = spendingCategories.reduce((sum, key) => sum + silverSpent[key], 0)
        + (silverSpent.autoRespec ?? silverSpent.auto_respec ?? 0) + marketMailSpent;
    return { earned, spent, net: earned - spent };
}

export interface LiveSessionState {
    server?: AlbionServer;
    resources: LiveLootHighlight[];
    resourcesGrouped?: boolean;
    silverSpent: Spending;
    silverPickups?: SilverPickupTotals | null;
    respec?: ReSpecPoints | null;
    marketMailIncome?: number;
    marketMailSpent?: number;
    marketMailCount?: number;
    contentType?: SessionContentType | null;
    zoneId?: string | null;
    zoneParentId?: string | null;
    zoneTier: number | null;
    status: LiveSessionStatus;
    startedAt: number | null;
    elapsedMs: number;
    dungeonsCompleted: number;
    estimatedSilver: number;
    totalFame: number;
    famePerHour: number | null;
    damageTaken: number;
    damageDealt: number;
    healingDone: number;
    dps: number;
    chests: Record<ChestRarity, number>;
    lootBags: LiveLootBagsSummary;
    highlightedLoot: LiveLootHighlight[];
    recentPickups: LiveLootHighlight[];
    zoneName: string | null;
    detectedPlayerName?: string | null;
    profileMismatch?: ProfileMismatchInfo | null;
}

const STORAGE_KEY = "endurance_live_session_v2";
const LIVE_SESSION_EVENT = "endurance://live-session";
const COMBAT_LOOT_EVENT = "endurance://combat-loot-update";
const LISTENER_STATUS_EVENT = "endurance://listener-status";
const LAN_QR_STATUS_EVENT = "endurance://lan-qr-status";

export function createIdleLiveSession(): LiveSessionState {
    return {
        status: "waiting",
        startedAt: null,
        elapsedMs: 0,
        dungeonsCompleted: 0,
        estimatedSilver: 0,
        resources: [],
        zoneTier: null,
        silverSpent: { repairs: 0, purchases: 0, trades: 0, taxes: 0, other: 0, withheld: 0 },
        totalFame: 0,
        famePerHour: null,
        damageTaken: 0,
        damageDealt: 0,
        healingDone: 0,
        dps: 0,
        chests: {
            green: 0,
            blue: 0,
            purple: 0,
            gold: 0,
        },
        lootBags: {
            bagsOpened: 0,
            itemsCount: 0,
            runes: 0,
            souls: 0,
            relics: 0,
        },
        highlightedLoot: [],
        recentPickups: [],
        zoneName: null,
        zoneId: null,
        zoneParentId: null,
        contentType: null,
        silverPickups: null,
        respec: null,
        marketMailIncome: 0,
        marketMailSpent: 0,
        marketMailCount: 0,
        detectedPlayerName: null,
        profileMismatch: null,
    };
}

function normalizeServer(raw: unknown): AlbionServer | null {
    return raw === "americas" || raw === "europe" || raw === "asia" ? raw : null;
}

export function normalizeProfileMismatch(raw: unknown): ProfileMismatchInfo | null {
    if (!raw || typeof raw !== "object") return null;
    const obj = raw as Record<string, unknown>;
    const activeServer = normalizeServer(obj.activeServer ?? obj.active_server);
    if (!activeServer) return null;
    const detectedPlayerRaw = obj.detectedPlayerName ?? obj.detected_player_name;
    const activeProfileRaw = obj.activeProfileName ?? obj.active_profile_name;
    const detectedServer = normalizeServer(obj.detectedServer ?? obj.detected_server);
    return {
        detectedPlayerName:
            typeof detectedPlayerRaw === "string" && detectedPlayerRaw.trim() ? detectedPlayerRaw.trim() : null,
        detectedServer,
        activeProfileName:
            typeof activeProfileRaw === "string" && activeProfileRaw.trim() ? activeProfileRaw.trim() : null,
        activeServer,
    };
}

export function sameProfileMismatch(a?: ProfileMismatchInfo | null, b?: ProfileMismatchInfo | null): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return (
        (a.detectedPlayerName ?? null) === (b.detectedPlayerName ?? null) &&
        (a.detectedServer ?? null) === (b.detectedServer ?? null) &&
        (a.activeProfileName ?? null) === (b.activeProfileName ?? null) &&
        a.activeServer === b.activeServer
    );
}

function clampNonNegInt(val: unknown): number {
    if (typeof val !== "number" && typeof val !== "string") return 0;
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(n)) : 0;
}

function normalizeLootList(
    rawList: unknown,
    sortByValue: boolean,
    maxItems = sortByValue ? 12 : 200,
): LiveLootHighlight[] {
    if (!Array.isArray(rawList)) return [];
    const items = rawList
        .filter(
            (item): item is LiveLootHighlight =>
                Boolean(item) &&
                typeof item.itemId === "string" &&
                item.itemId.trim().length > 0 &&
                !isUnlockNotification(item.itemId),
        )
        .map(
            (item, idx): LiveLootHighlight => ({
                id: typeof item.id === "string" && item.id.trim() ? item.id : `${item.itemId}-${idx}`,
                itemId: item.itemId.trim().toUpperCase(),
                nameEs: typeof item.nameEs === "string" && item.nameEs.trim() ? item.nameEs.trim() : item.itemId,
                nameEn: typeof item.nameEn === "string" && item.nameEn.trim() ? item.nameEn.trim() : item.itemId,
                quality: Math.min(5, Math.max(1, clampNonNegInt(item.quality) || 1)),
                quantity: Math.max(1, clampNonNegInt(item.quantity) || 1),
                estimatedSilver: clampNonNegInt(item.estimatedSilver),
                source: item.source === "bag" ? "bag" : item.source === "pickup" ? "pickup" : "chest",
                chestRarity:
                    item.chestRarity === "green" ||
                    item.chestRarity === "blue" ||
                    item.chestRarity === "purple" ||
                    item.chestRarity === "gold"
                        ? item.chestRarity
                        : undefined,
                pickedAtMs: clampNonNegInt(item.pickedAtMs) || undefined,
            }),
        );

    if (sortByValue) {
        items.sort((a, b) => b.estimatedSilver - a.estimatedSilver);
    }
    return items.slice(0, maxItems);
}

// Sessions saved by earlier versions can contain raw instance identifiers.
function storedZoneName(raw?: string | null): string | null {
    const name = typeof raw === "string" ? raw.trim() : "";
    if (!name) return null;
    if (/HIDEOUT@/i.test(name) || /^HIDEOUT$/i.test(name)) return "Escondite";
    if (/ISLAND@/i.test(name) || /^ISLAND$/i.test(name)) return "Isla";
    if (/DUNGEON@/i.test(name)) return "Mazmorra";
    if (/MISTS@/i.test(name)) return "Nieblas";
    if (/^\d+$/.test(name) || /@|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{32}/i.test(name)) return null;
    return name;
}

export function normalizeLiveSession(raw: Partial<LiveSessionState> | null | undefined): LiveSessionState {
    const base = createIdleLiveSession();
    if (!raw || typeof raw !== "object") return base;

    const status: LiveSessionStatus = raw.status === "active" ? "active" : "waiting";
    const startedAt =
        typeof raw.startedAt === "number" &&
        Number.isFinite(raw.startedAt) &&
        raw.startedAt > 0 &&
        raw.startedAt <= 8.64e15
            ? raw.startedAt
            : null;

    const chests = raw.chests;
    const bags = raw.lootBags;

    return {
        status,
        server: normalizeServer(raw.server) ?? undefined,
        startedAt,
        elapsedMs: clampNonNegInt(raw.elapsedMs),
        dungeonsCompleted: clampNonNegInt(raw.dungeonsCompleted),
        estimatedSilver: clampNonNegInt(raw.estimatedSilver),
        resources: normalizeLootList(raw.resources ?? raw.recentPickups, false, 2048),
        resourcesGrouped: raw.resourcesGrouped ?? Array.isArray(raw.resources),
        zoneTier:
            Number.isInteger(raw.zoneTier) && raw.zoneTier && raw.zoneTier > 0 && raw.zoneTier <= 8
                ? raw.zoneTier
                : null,
        silverSpent: {
            repairs: clampNonNegInt(raw.silverSpent?.repairs),
            purchases: clampNonNegInt(raw.silverSpent?.purchases),
            trades: clampNonNegInt(raw.silverSpent?.trades),
            taxes: clampNonNegInt(raw.silverSpent?.taxes),
            other: clampNonNegInt(raw.silverSpent?.other),
            autoRespec: clampNonNegInt(raw.silverSpent?.autoRespec ?? raw.silverSpent?.auto_respec),
            tradeReceived: clampNonNegInt(raw.silverSpent?.tradeReceived ?? raw.silverSpent?.trade_received),
            saleNet: clampNonNegInt(raw.silverSpent?.saleNet ?? raw.silverSpent?.sale_net),
            saleTax: clampNonNegInt(raw.silverSpent?.saleTax ?? raw.silverSpent?.sale_tax),
            withheld: Math.min(clampNonNegInt(raw.silverSpent?.taxes), clampNonNegInt(raw.silverSpent?.withheld)),
        },
        silverPickups: raw.silverPickups ? {
            preTaxFp: clampNonNegInt(raw.silverPickups.preTaxFp),
            netFp: clampNonNegInt(raw.silverPickups.netFp),
            clusterTaxFp: clampNonNegInt(raw.silverPickups.clusterTaxFp),
            guildTaxFp: clampNonNegInt(raw.silverPickups.guildTaxFp),
            alliancePenaltyFp: clampNonNegInt(raw.silverPickups.alliancePenaltyFp),
            premium: typeof raw.silverPickups.premium === "boolean" ? raw.silverPickups.premium : null,
        } : null,
        respec: raw.respec ? {
            balanceFp: raw.respec.balanceFp == null ? null : clampNonNegInt(raw.respec.balanceFp),
            gainedFp: clampNonNegInt(raw.respec.gainedFp),
            paidSilverFp: clampNonNegInt(raw.respec.paidSilverFp),
        } : null,
        marketMailIncome: clampNonNegInt(raw.marketMailIncome),
        marketMailSpent: clampNonNegInt(raw.marketMailSpent),
        marketMailCount: clampNonNegInt(raw.marketMailCount),
        totalFame: clampNonNegInt(raw.totalFame),
        famePerHour: raw.famePerHour == null ? null : clampNonNegInt(raw.famePerHour),
        damageTaken: clampNonNegInt(raw.damageTaken),
        damageDealt: clampNonNegInt(raw.damageDealt),
        healingDone: clampNonNegInt(raw.healingDone),
        dps: clampNonNegInt(raw.dps),
        chests: {
            green: clampNonNegInt(chests?.green),
            blue: clampNonNegInt(chests?.blue),
            purple: clampNonNegInt(chests?.purple),
            gold: clampNonNegInt(chests?.gold),
        },
        lootBags: {
            bagsOpened: clampNonNegInt(bags?.bagsOpened),
            itemsCount: clampNonNegInt(bags?.itemsCount),
            runes: clampNonNegInt(bags?.runes),
            souls: clampNonNegInt(bags?.souls),
            relics: clampNonNegInt(bags?.relics),
        },
        highlightedLoot: normalizeLootList(raw.highlightedLoot, true, 12),
        recentPickups: normalizeLootList(raw.recentPickups, false, 200),
        zoneName: storedZoneName(raw.zoneName),
        zoneId: typeof raw.zoneId === "string" ? raw.zoneId.trim() || null : null,
        zoneParentId: typeof raw.zoneParentId === "string" ? raw.zoneParentId.trim() || null : null,
        contentType: contentTypes.find(type => type === raw.contentType) ?? null,
        detectedPlayerName:
            typeof raw.detectedPlayerName === "string" && raw.detectedPlayerName.trim().length > 0
                ? raw.detectedPlayerName.trim()
                : null,
        profileMismatch: normalizeProfileMismatch(raw.profileMismatch),
    };
}

// Keep the cached table mounted on combat-only ticks. The local clock
// already extrapolates elapsed time, fame per hour and damage per second.
export function mergeSession(previous: LiveSessionState, next: LiveSessionState): LiveSessionState {
    const reuse = (a: LiveLootHighlight[], b: LiveLootHighlight[]) =>
        a.length === b.length &&
        a.every((item, i) => {
            const other = b[i];
            return (
                item.id === other.id &&
                item.itemId === other.itemId &&
                item.quality === other.quality &&
                item.quantity === other.quantity &&
                item.estimatedSilver === other.estimatedSilver &&
                item.source === other.source &&
                item.nameEs === other.nameEs &&
                item.nameEn === other.nameEn &&
                item.pickedAtMs === other.pickedAtMs &&
                item.chestRarity === other.chestRarity
            );
        })
            ? a
            : b;
    const resources = reuse(previous.resources, next.resources);
    const recentPickups = reuse(previous.recentPickups, next.recentPickups);
    const highlightedLoot = reuse(previous.highlightedLoot, next.highlightedLoot);
    if (
        resources === previous.resources && previous.resourcesGrouped === next.resourcesGrouped &&
        previous.zoneTier === next.zoneTier &&
        JSON.stringify(previous.silverSpent) === JSON.stringify(next.silverSpent) &&
        recentPickups === previous.recentPickups &&
        highlightedLoot === previous.highlightedLoot &&
        previous.status === next.status && previous.server === next.server &&
        previous.startedAt === next.startedAt &&
        previous.detectedPlayerName === next.detectedPlayerName &&
        previous.zoneName === next.zoneName &&
        previous.zoneId === next.zoneId &&
        previous.zoneParentId === next.zoneParentId &&
        previous.contentType === next.contentType &&
        previous.marketMailIncome === next.marketMailIncome &&
        previous.marketMailSpent === next.marketMailSpent &&
        previous.marketMailCount === next.marketMailCount &&
        JSON.stringify(previous.silverPickups) === JSON.stringify(next.silverPickups) &&
        JSON.stringify(previous.respec) === JSON.stringify(next.respec) &&
        sameProfileMismatch(previous.profileMismatch, next.profileMismatch) &&
        previous.damageTaken === next.damageTaken &&
        previous.damageDealt === next.damageDealt &&
        previous.dps === next.dps &&
        previous.healingDone === next.healingDone &&
        previous.totalFame === next.totalFame &&
        previous.dungeonsCompleted === next.dungeonsCompleted &&
        previous.estimatedSilver === next.estimatedSilver &&
        JSON.stringify(previous.chests) === JSON.stringify(next.chests) &&
        JSON.stringify(previous.lootBags) === JSON.stringify(next.lootBags)
    )
        return previous;
    return { ...next, resources, recentPickups, highlightedLoot };
}

export function loadLiveSession(): LiveSessionState {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return createIdleLiveSession();
        return normalizeLiveSession(JSON.parse(raw) as Partial<LiveSessionState>);
    } catch {
        return createIdleLiveSession();
    }
}

export function saveLiveSession(state: LiveSessionState): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
        /* ignore storage quota errors */
    }
}

export function hasLiveSessionActivity(session: LiveSessionState): boolean {
    const totalChests = session.chests.green + session.chests.blue + session.chests.purple + session.chests.gold;
    return (
        session.status === "active" ||
        session.dungeonsCompleted > 0 ||
        session.estimatedSilver > 0 ||
        sessionEconomy(session).spent > 0 ||
        session.totalFame > 0 ||
        session.damageTaken > 0 ||
        session.damageDealt > 0 ||
        session.healingDone > 0 ||
        totalChests > 0 ||
        session.lootBags.bagsOpened > 0 ||
        session.lootBags.itemsCount > 0 ||
        session.lootBags.runes > 0 ||
        session.lootBags.souls > 0 ||
        session.lootBags.relics > 0 ||
        session.highlightedLoot.length > 0 ||
        session.recentPickups.length > 0
    );
}

/**
 * Subscribes to automatic in-game session snapshots emitted by the desktop app.
 * Safely becomes a no-op outside the desktop runtime.
 */
export async function subscribeLiveSessionUpdates(onUpdate: (next: LiveSessionState) => void): Promise<() => void> {
    try {
        const unlisten = await listenInRuntime<Partial<LiveSessionState>>(LIVE_SESSION_EVENT, payload => {
            onUpdate(normalizeLiveSession(payload));
        });
        return unlisten;
    } catch {
        return () => {};
    }
}

export async function subscribeCombatLootUpdates(onUpdate: (next: CombatLootLiveUpdate) => void): Promise<() => void> {
    try {
        return await listenInRuntime<CombatLootLiveUpdate>(COMBAT_LOOT_EVENT, payload => {
            if (payload) onUpdate(payload);
        });
    } catch {
        return () => {};
    }
}

export async function subscribeListenerStatus(onUpdate: (next: ListenerStatusPayload) => void): Promise<() => void> {
    try {
        return await listenInRuntime<ListenerStatusPayload>(LISTENER_STATUS_EVENT, payload => {
            if (payload) onUpdate(payload);
        });
    } catch {
        return () => {};
    }
}

export async function subscribeLanQrStatus(onUpdate: (next: LanQrStatus) => void): Promise<() => void> {
    try {
        return await listenInRuntime<LanQrStatus>(LAN_QR_STATUS_EVENT, payload => {
            if (payload) onUpdate(payload);
        });
    } catch {
        return () => {};
    }
}

export function formatDurationHms(elapsedMs: number): string {
    const totalSecs = Math.floor(nonNegative(elapsedMs) / 1000);
    const hh = Math.floor(totalSecs / 3600);
    const mm = Math.floor((totalSecs % 3600) / 60);
    const ss = totalSecs % 60;
    return [hh, mm, ss].map(n => String(n).padStart(2, "0")).join(":");
}

// Keep the last 60 ten-second samples even while Individual is off screen.
// This is session data only. It never enters the persistent daily totals.
type PaceSample = { bucket: number; silver: number; fame: number };
let paceSession: number | null = null;
let paceSamples: PaceSample[] = [];

export function sessionPace(session: LiveSessionState, elapsedMs: number) {
    const prior = session.startedAt === paceSession ? paceSamples : [];
    const silver = computeHourlyRate(session.estimatedSilver, elapsedMs);
    const fame = computeHourlyRate(session.totalFame, elapsedMs);
    if (session.status !== "active" || silver === null || fame === null) return prior;
    const bucket = Math.floor(elapsedMs / 10000);
    const last = prior[prior.length - 1];
    if (last && last.bucket > bucket) return prior;
    const history = last?.bucket === bucket ? prior.slice(0, -1) : prior.slice(-59);
    return [...history, { bucket, silver, fame }];
}

export function recordSessionPace(session: LiveSessionState) {
    const bucket = Math.floor(session.elapsedMs / 10000);
    if (paceSession === session.startedAt && paceSamples[paceSamples.length - 1]?.bucket === bucket) return;
    paceSamples = sessionPace(session, session.elapsedMs);
    paceSession = session.startedAt;
}
