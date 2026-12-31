import type { ActiveTab } from "../components/TopNav";
import type { Language } from "../types/endurance";

export type NotificationCategory = "capture" | "loot" | "audit";

export interface AppNotification {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  timestampMs: number;
  read: boolean;
  targetTab?: ActiveTab;
}

const STORAGE_KEY = "endurance_notifications_v2";
const MAX_NOTIFICATIONS = 24;
const VALID_CATEGORIES = new Set<string>(["capture", "loot", "audit"]);

export function loadNotifications(): AppNotification[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (n): n is AppNotification =>
          Boolean(n) &&
          typeof n.id === "string" &&
          typeof n.title === "string" &&
          typeof n.body === "string" && typeof n.read === "boolean" &&
          Number.isSafeInteger(n.timestampMs) && n.timestampMs >= 0 && n.timestampMs <= 8.64e15 &&
          (n.targetTab === undefined ||
            ["home", "combatloot", "battles", "market", "news", "mobileqr", "settings"].includes(n.targetTab)) &&
          VALID_CATEGORIES.has(n.category),
      )
      .slice(0, MAX_NOTIFICATIONS);
  } catch {
    return [];
  }
}

export function saveNotifications(items: AppNotification[]): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_NOTIFICATIONS)),
    );
  } catch {
    /* ignore storage quota failures */
  }
}

export function pushNotification(
  prev: AppNotification[],
  entry: Omit<AppNotification, "id" | "timestampMs" | "read"> & {
    dedupeKey?: string;
    timestampMs?: number;
  },
): AppNotification[] {
  const now = entry.timestampMs ?? Date.now();
  // Avoid flooding identical notifications within 90 seconds
  if (entry.dedupeKey) {
    const recentDup = prev.find(
      (item) =>
        item.id.startsWith(`${entry.dedupeKey}:`) &&
        now - item.timestampMs < 90_000,
    );
    if (recentDup) return prev;
  }

  const id = `${entry.dedupeKey ?? entry.category}:${now}:${Math.random().toString(36).slice(2, 6)}`;
  const nextItem: AppNotification = {
    id,
    category: entry.category,
    title: entry.title,
    body: entry.body,
    timestampMs: now,
    read: false,
    targetTab: entry.targetTab,
  };
  const next = [nextItem, ...prev].slice(0, MAX_NOTIFICATIONS);
  saveNotifications(next);
  return next;
}

export function formatNotificationTime(
  timestampMs: number,
  language: Language,
  nowMs = Date.now(),
): string {
  const diffSecs = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSecs < 60) {
    return language === "es" ? "Ahora" : "Just now";
  }
  const diffMins = Math.floor(diffSecs / 60);
  if (diffMins < 60) {
    return language === "es" ? `Hace ${diffMins} min` : `${diffMins}m ago`;
  }
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    return language === "es" ? `Hace ${diffHours} h` : `${diffHours}h ago`;
  }
  const dt = new Date(timestampMs);
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  const day = dt.getDate();
  const mon = dt.getMonth() + 1;
  return `${day}/${mon} · ${hh}:${mm}`;
}
