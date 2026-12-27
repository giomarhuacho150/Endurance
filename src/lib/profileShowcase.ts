import { DEFAULT_PROFILE_BANNER, normalizeAvatarKey } from "./avatar";

const BUILTIN_BANNER_COUNT = 27;

export const BUILTIN_PROFILE_BANNERS: readonly string[] = [
  DEFAULT_PROFILE_BANNER,
  ...Array.from(
    { length: BUILTIN_BANNER_COUNT },
    (_, idx) => `/assets/banners/banner-${String(idx + 1).padStart(2, "0")}.jpg`,
  ),
];

export interface PlayerShowcasePrefs {
  bannerUrl: string | null;
  discord: string;
  twitch: string;
  social: string;
}

interface PersistedShowcaseV1 {
  version: 1;
  players: Record<string, PlayerShowcasePrefs>;
}

const STORAGE_KEY = "pandora_profile_showcase_v1";

const EMPTY_PREFS: PlayerShowcasePrefs = {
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
  const bannerUrl =
    typeof raw?.bannerUrl === "string" &&
    (raw.bannerUrl.startsWith("data:image/") ||
      raw.bannerUrl.startsWith("/assets/"))
      ? raw.bannerUrl
      : null;

  return {
    bannerUrl,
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
  return writeEnvelope(env);
}

export function resolveBannerUrl(prefs: PlayerShowcasePrefs): string {
  return prefs.bannerUrl || DEFAULT_PROFILE_BANNER;
}
