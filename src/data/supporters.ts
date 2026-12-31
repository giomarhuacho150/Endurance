import { api } from "../lib/tauri";
import { isTauriRuntime } from "../lib/webAdapter.ts";
import type { Language } from "../types/endurance";

export interface SupporterEntry {
    name: string;
    silver: number;
    item?: string;
    server?: string;
}

export interface SupportersData {
    recipient: string;
    server: string;
    personalDiscord?: string;
    communityDiscordUrl?: string;
    supporters: SupporterEntry[];
}

export const SUPPORTERS_REMOTE_URL = "https://raw.githubusercontent.com/giomarhuacho150/Endurance/main/supporters.json";

export const DEFAULT_SUPPORTERS_DATA: SupportersData = {
    recipient: "",
    server: "América",
    communityDiscordUrl: "",
    supporters: [],
};

let sessionCache: SupportersData | null = null;
let inFlightPromise: Promise<SupportersData> | null = null;

function normalizeSupportersPayload(raw: unknown): SupportersData | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    if (!Array.isArray(record.supporters)) return null;

    const recipient =
        typeof record.recipient === "string" && record.recipient.trim().length > 0
            ? record.recipient.trim()
            : DEFAULT_SUPPORTERS_DATA.recipient;
    const server =
        typeof record.server === "string" && record.server.trim().length > 0
            ? record.server.trim()
            : DEFAULT_SUPPORTERS_DATA.server;
    const personalDiscord =
        typeof record.personalDiscord === "string" && record.personalDiscord.trim().length > 0
            ? record.personalDiscord.trim()
            : DEFAULT_SUPPORTERS_DATA.personalDiscord;
    const communityDiscordUrl = typeof record.communityDiscordUrl === "string" ? record.communityDiscordUrl.trim() : "";

    const supporters: SupporterEntry[] = [];
    for (const entry of record.supporters) {
        if (!entry || typeof entry !== "object") continue;
        const item = entry as Record<string, unknown>;
        const name = typeof item.name === "string" ? item.name.trim() : "";
        const silver =
            typeof item.silver === "number" && Number.isFinite(item.silver) && item.silver >= 0
                ? Math.round(item.silver)
                : null;
        if (!name || silver === null) continue;

        const giftedItem = typeof item.item === "string" && item.item.trim().length > 0 ? item.item.trim() : undefined;
        const entryServer =
            typeof item.server === "string" && item.server.trim().length > 0 ? item.server.trim() : undefined;

        supporters.push({
            name,
            silver,
            item: giftedItem,
            server: entryServer,
        });
    }

    supporters.sort((a, b) => b.silver - a.silver);
    return {
        recipient,
        server,
        personalDiscord,
        communityDiscordUrl,
        supporters,
    };
}

/**
 * Silently fetches the maintainer-curated supporters wall once per session
 * via the Rust backend (4s timeout, CSP-safe in packaged .exe/.AppImage builds)
 * and falls back gracefully to the bundled offline copy when offline or outside Tauri.
 */
export async function fetchSupportersData(): Promise<SupportersData> {
    if (sessionCache) return sessionCache;
    if (inFlightPromise) return inFlightPromise;

    inFlightPromise = (async () => {
        if (isTauriRuntime()) {
            try {
                const payload = await api.fetchSupporters();
                const parsed = normalizeSupportersPayload(payload);
                if (parsed) {
                    sessionCache = parsed;
                    return parsed;
                }
                return DEFAULT_SUPPORTERS_DATA;
            } catch {
                return DEFAULT_SUPPORTERS_DATA;
            } finally {
                inFlightPromise = null;
            }
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        try {
            const response = await fetch(SUPPORTERS_REMOTE_URL, {
                method: "GET",
                cache: "no-cache",
                signal: controller.signal,
            });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const payload: unknown = await response.json();
            const parsed = normalizeSupportersPayload(payload);
            if (parsed) {
                sessionCache = parsed;
                return parsed;
            }
            return DEFAULT_SUPPORTERS_DATA;
        } catch {
            return DEFAULT_SUPPORTERS_DATA;
        } finally {
            clearTimeout(timer);
            inFlightPromise = null;
        }
    })();

    return inFlightPromise;
}

export function formatSupporterSilver(amount: number, lang: Language): string {
    const safe = Math.max(0, Number.isFinite(amount) ? amount : 0);
    const unit = lang === "es" ? "plata" : "silver";
    if (safe >= 1_000_000_000) {
        return `${(safe / 1_000_000_000).toFixed(2)}B ${unit}`;
    }
    if (safe >= 1_000_000) {
        return `${(safe / 1_000_000).toFixed(2)}M ${unit}`;
    }
    if (safe >= 1_000) {
        return `${(safe / 1_000).toFixed(1).replace(/\.0$/, "")}K ${unit}`;
    }
    return `${Math.trunc(safe)} ${unit}`;
}
