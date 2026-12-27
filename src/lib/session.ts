import { listen } from "@tauri-apps/api/event";
import type {
  CombatLootLiveUpdate,
  LanQrStatus,
  ListenerStatusPayload,
} from "../types/pandora";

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

export interface LiveSessionState {
  status: LiveSessionStatus;
  startedAt: number | null;
  elapsedMs: number;
  dungeonsCompleted: number;
  estimatedSilver: number;
  chests: Record<ChestRarity, number>;
  lootBags: LiveLootBagsSummary;
  highlightedLoot: LiveLootHighlight[];
  recentPickups: LiveLootHighlight[];
  zoneName: string | null;
  detectedPlayerName?: string | null;
}

const STORAGE_KEY = "pandora_live_session_v2";
const LIVE_SESSION_EVENT = "pandora://live-session";
const COMBAT_LOOT_EVENT = "pandora://combat-loot-update";
const LISTENER_STATUS_EVENT = "pandora://listener-status";
const LAN_QR_STATUS_EVENT = "pandora://lan-qr-status";

export function createIdleLiveSession(): LiveSessionState {
  return {
    status: "waiting",
    startedAt: null,
    elapsedMs: 0,
    dungeonsCompleted: 0,
    estimatedSilver: 0,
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
    detectedPlayerName: null,
  };
}

function clampNonNegInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function normalizeLootList(
  rawList: unknown,
  sortByValue: boolean,
): LiveLootHighlight[] {
  if (!Array.isArray(rawList)) return [];
  const items = rawList
    .filter(
      (item): item is LiveLootHighlight =>
        Boolean(item) &&
        typeof item.itemId === "string" &&
        item.itemId.trim().length > 0,
    )
    .map((item, idx): LiveLootHighlight => ({
      id:
        typeof item.id === "string" && item.id.trim()
          ? item.id
          : `${item.itemId}-${idx}`,
      itemId: item.itemId.trim().toUpperCase(),
      nameEs:
        typeof item.nameEs === "string" && item.nameEs.trim()
          ? item.nameEs.trim()
          : item.itemId,
      nameEn:
        typeof item.nameEn === "string" && item.nameEn.trim()
          ? item.nameEn.trim()
          : item.itemId,
      quality: Math.min(5, Math.max(1, clampNonNegInt(item.quality) || 1)),
      quantity: Math.max(1, clampNonNegInt(item.quantity) || 1),
      estimatedSilver: clampNonNegInt(item.estimatedSilver),
      source:
        item.source === "bag"
          ? "bag"
          : item.source === "pickup"
            ? "pickup"
            : "chest",
      chestRarity:
        item.chestRarity === "green" ||
        item.chestRarity === "blue" ||
        item.chestRarity === "purple" ||
        item.chestRarity === "gold"
          ? item.chestRarity
          : undefined,
      pickedAtMs: clampNonNegInt(item.pickedAtMs) || undefined,
    }));

  if (sortByValue) {
    items.sort((a, b) => b.estimatedSilver - a.estimatedSilver);
  }
  return items.slice(0, 12);
}

export function normalizeLiveSession(
  raw: Partial<LiveSessionState> | null | undefined,
): LiveSessionState {
  const base = createIdleLiveSession();
  if (!raw || typeof raw !== "object") return base;

  const status: LiveSessionStatus =
    raw.status === "active" ? "active" : "waiting";
  const startedAt =
    typeof raw.startedAt === "number" &&
    Number.isFinite(raw.startedAt) &&
    raw.startedAt > 0
      ? raw.startedAt
      : null;

  const chests = raw.chests;
  const bags = raw.lootBags;

  return {
    status,
    startedAt,
    elapsedMs: clampNonNegInt(raw.elapsedMs),
    dungeonsCompleted: clampNonNegInt(raw.dungeonsCompleted),
    estimatedSilver: clampNonNegInt(raw.estimatedSilver),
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
    highlightedLoot: normalizeLootList(raw.highlightedLoot, true),
    recentPickups: normalizeLootList(raw.recentPickups, false),
    zoneName:
      typeof raw.zoneName === "string" && raw.zoneName.trim().length > 0
        ? raw.zoneName.trim()
        : null,
    detectedPlayerName:
      typeof raw.detectedPlayerName === "string" &&
      raw.detectedPlayerName.trim().length > 0
        ? raw.detectedPlayerName.trim()
        : null,
  };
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
  const totalChests =
    session.chests.green +
    session.chests.blue +
    session.chests.purple +
    session.chests.gold;
  return (
    session.status === "active" ||
    session.dungeonsCompleted > 0 ||
    session.estimatedSilver > 0 ||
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
export async function subscribeLiveSessionUpdates(
  onUpdate: (next: LiveSessionState) => void,
): Promise<() => void> {
  try {
    const unlisten = await listen<Partial<LiveSessionState>>(
      LIVE_SESSION_EVENT,
      (event) => {
        onUpdate(normalizeLiveSession(event.payload));
      },
    );
    return unlisten;
  } catch {
    return () => {};
  }
}

export async function subscribeCombatLootUpdates(
  onUpdate: (next: CombatLootLiveUpdate) => void,
): Promise<() => void> {
  try {
    return await listen<CombatLootLiveUpdate>(COMBAT_LOOT_EVENT, (event) => {
      if (event.payload) onUpdate(event.payload);
    });
  } catch {
    return () => {};
  }
}

export async function subscribeListenerStatus(
  onUpdate: (next: ListenerStatusPayload) => void,
): Promise<() => void> {
  try {
    return await listen<ListenerStatusPayload>(
      LISTENER_STATUS_EVENT,
      (event) => {
        if (event.payload) onUpdate(event.payload);
      },
    );
  } catch {
    return () => {};
  }
}

export async function subscribeLanQrStatus(
  onUpdate: (next: LanQrStatus) => void,
): Promise<() => void> {
  try {
    return await listen<LanQrStatus>(LAN_QR_STATUS_EVENT, (event) => {
      if (event.payload) onUpdate(event.payload);
    });
  } catch {
    return () => {};
  }
}

export function formatDurationHms(elapsedMs: number): string {
  const totalSecs = Math.max(0, Math.floor(elapsedMs / 1000));
  const hh = Math.floor(totalSecs / 3600);
  const mm = Math.floor((totalSecs % 3600) / 60);
  const ss = totalSecs % 60;
  return [hh, mm, ss].map((n) => String(n).padStart(2, "0")).join(":");
}

export function computeSilverPerHour(silver: number, elapsedMs: number): number {
  if (silver <= 0 || elapsedMs <= 0) return 0;
  if (elapsedMs < 60_000) return silver;
  const hours = elapsedMs / 3_600_000;
  return Math.round(silver / hours);
}
