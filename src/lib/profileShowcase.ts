import { DEFAULT_PROFILE_BANNER, normalizeAvatarKey } from "./avatar";
import {
  ALL_ALBION_BANNERS,
  CENTER_FRAME,
  clampFrame,
  normalizeBannerUrl,
  type BannerFrame,
} from "./bannerCatalog";

export { CENTER_FRAME, clampFrame, type BannerFrame };

export const BUILTIN_PROFILE_BANNERS: readonly string[] = ALL_ALBION_BANNERS;

export interface PlayerShowcasePrefs {
  frame: BannerFrame;
  bannerUrl: string | null;
  discord: string;
  twitch: string;
  social: string;
}

interface PersistedShowcaseV1 {
  version: 1;
  players: Record<string, PlayerShowcasePrefs>;
}

const STORAGE_KEY = "endurance_profile_showcase_v1";

const EMPTY_PREFS: PlayerShowcasePrefs = {
  frame: CENTER_FRAME,
  bannerUrl: null,
  discord: "",
  twitch: "",
  social: "",
};

function readEnvelope(): PersistedShowcaseV1 {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { version: 1, players: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedShowcaseV1> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.players !== "object" ||
      Array.isArray(parsed.players) ||
      parsed.players === null
    ) {
      return { version: 1, players: {} };
    }
    return { version: 1, players: parsed.players };
  } catch {
    return { version: 1, players: {} };
  }
}

function writeEnvelope(envelope: PersistedShowcaseV1): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

function sanitizeHandle(val: unknown): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, 80);
}

function sanitizePrefs(
  raw: Partial<PlayerShowcasePrefs> | null | undefined,
): PlayerShowcasePrefs {
  const bannerUrl = normalizeBannerUrl(raw?.bannerUrl);

  return {
    bannerUrl,
    frame: raw?.bannerUrl && !bannerUrl ? CENTER_FRAME : clampFrame(raw?.frame),
    discord: sanitizeHandle(raw?.discord),
    twitch: sanitizeHandle(raw?.twitch),
    social: sanitizeHandle(raw?.social),
  };
}

export function loadPlayerShowcase(
  playerName: string | null | undefined,
): PlayerShowcasePrefs {
  const key = normalizeAvatarKey(playerName);
  if (!key) return { ...EMPTY_PREFS };
  const env = readEnvelope();
  return sanitizePrefs(env.players[key]);
}

export function savePlayerShowcase(
  playerName: string | null | undefined,
  prefs: PlayerShowcasePrefs,
): boolean {
  const key = normalizeAvatarKey(playerName);
  if (!key) return false;
  const env = readEnvelope();
  env.players[key] = sanitizePrefs(prefs);
  const ok = writeEnvelope(env);
  if (ok) {
    emitShowcaseUpdate(key);
  }
  return ok;
}

const showcaseChangeListeners = new Set<(playerKey: string) => void>();

function emitShowcaseUpdate(playerKey: string): void {
  for (const listener of showcaseChangeListeners) {
    listener(playerKey);
  }
}

export function subscribeShowcaseChange(
  listener: (playerKey: string) => void,
): () => void {
  showcaseChangeListeners.add(listener);
  return () => {
    showcaseChangeListeners.delete(listener);
  };
}

export function resolveBannerUrl(prefs: PlayerShowcasePrefs): string {
  return prefs.bannerUrl || DEFAULT_PROFILE_BANNER;
}

const decodedBannerUrls = new Set<string>();
const failedBannerUrls = new Set<string>();
const bannerListeners = new Set<() => void>();
let galleryPreloadStarted = false;

function emitBannerUpdate(): void {
  for (const listener of bannerListeners) {
    listener();
  }
}

export function isBannerDecoded(url: string): boolean {
  return decodedBannerUrls.has(url);
}

export function isBannerFailed(url: string): boolean {
  return failedBannerUrls.has(url);
}

export function markBannerDecoded(url: string): void {
  if (!decodedBannerUrls.has(url)) {
    decodedBannerUrls.add(url);
    emitBannerUpdate();
  }
}

export function markBannerFailed(url: string): void {
  if (!failedBannerUrls.has(url)) {
    failedBannerUrls.add(url);
    emitBannerUpdate();
  }
}

export function subscribeBannerGalleryState(listener: () => void): () => void {
  bannerListeners.add(listener);
  return () => {
    bannerListeners.delete(listener);
  };
}

/**
 * Idempotently preloads and decodes bundled HD profile banner thumbnails so
 * opening or browsing the banner picker never flashes blank gray tiles.
 */
export function preloadBannerGallery(): void {
  if (galleryPreloadStarted || typeof Image === "undefined") return;
  galleryPreloadStarted = true;

  for (const url of BUILTIN_PROFILE_BANNERS) {
    if (decodedBannerUrls.has(url) || failedBannerUrls.has(url)) continue;
    const img = new Image();
    img.decoding = "async";
    const onReady = () => {
      markBannerDecoded(url);
    };
    const onFail = () => {
      markBannerFailed(url);
    };
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(onReady).catch(onReady);
      } else {
        onReady();
      }
    };
    img.onerror = onFail;
    img.src = url;
  }
}
