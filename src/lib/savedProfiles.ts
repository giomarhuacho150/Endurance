import type {
  AlbionServer,
  AppConfig,
  PlayerProfileSnapshot,
} from "../types/endurance";

export interface SavedPlayerProfile {
  key: string; // `${server}:${playerId}`
  server: AlbionServer;
  playerId: string;
  playerName: string;
  guildName: string | null;
  allianceName: string | null;
  mainWeaponId: string | null;
  killFame: number;
  lastUsedAtMs: number;
}

const STORAGE_KEY = "endurance_saved_profiles_v1";

export function makeProfileKey(server: AlbionServer, playerId: string): string {
  return `${server}:${playerId.trim()}`;
}

export function loadSavedProfiles(): SavedPlayerProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const profiles = parsed
      .filter(
        (p): p is SavedPlayerProfile =>
          Boolean(p) &&
          ["americas", "europe", "asia"].includes(p.server) &&
          typeof p.playerId === "string" &&
          typeof p.playerName === "string" &&
          /^[a-zA-Z0-9_=-]{1,128}$/.test(p.playerId.trim()) &&
          p.playerName.trim().length <= 128 && !/[\x00-\x1f]/.test(p.playerName) &&
          p.playerName.trim().length > 0,
      )
      .slice(0, 12)
      .map((p) => ({
        key: makeProfileKey(p.server as AlbionServer, p.playerId),
        server: p.server as AlbionServer,
        playerId: p.playerId.trim(),
        playerName: p.playerName.trim(),
        guildName: typeof p.guildName === "string" ? p.guildName : null,
        allianceName: typeof p.allianceName === "string" ? p.allianceName : null,
        mainWeaponId: typeof p.mainWeaponId === "string" ? p.mainWeaponId : null,
        killFame: Number.isSafeInteger(p.killFame) && p.killFame > 0 ? p.killFame : 0,
        lastUsedAtMs: Number.isSafeInteger(p.lastUsedAtMs) && p.lastUsedAtMs > 0 && p.lastUsedAtMs <= 8.64e15
          ? Number(p.lastUsedAtMs)
          : 0,
      }));
    return [...new Map(profiles.map(p => [p.key, p])).values()];
  } catch {
    return [];
  }
}

export function persistSavedProfiles(profiles: SavedPlayerProfile[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles.slice(0, 12)));
  } catch {
    /* ignore storage quota failures */
  }
}

export function upsertSavedProfile(
  profiles: SavedPlayerProfile[],
  entry: Omit<SavedPlayerProfile, "key">,
): SavedPlayerProfile[] {
  const key = makeProfileKey(entry.server, entry.playerId);
  const existing = profiles.find((p) => p.key === key);
  const merged: SavedPlayerProfile = {
    key,
    server: entry.server,
    playerId: entry.playerId,
    playerName: entry.playerName,
    guildName: entry.guildName ?? existing?.guildName ?? null,
    allianceName: entry.allianceName ?? existing?.allianceName ?? null,
    mainWeaponId: entry.mainWeaponId ?? existing?.mainWeaponId ?? null,
    killFame: entry.killFame || existing?.killFame || 0,
    lastUsedAtMs: Math.max(entry.lastUsedAtMs, existing?.lastUsedAtMs ?? 0),
  };
  const next = [merged, ...profiles.filter((p) => p.key !== key)].sort(
    (a, b) => b.lastUsedAtMs - a.lastUsedAtMs,
  );
  persistSavedProfiles(next);
  return next;
}

export function removeSavedProfile(
  profiles: SavedPlayerProfile[],
  key: string,
): SavedPlayerProfile[] {
  const next = profiles.filter((p) => p.key !== key);
  persistSavedProfiles(next);
  return next;
}

/**
 * Merges persisted saved profiles with `config.region_sessions` and cached `regionSnapshots`
 * so previously linked accounts are immediately visible in the Netflix-style entry gate.
 */
export function mergeProfilesFromConfig(
  stored: SavedPlayerProfile[],
  config: AppConfig,
  regionSnapshots: Record<string, PlayerProfileSnapshot>,
): SavedPlayerProfile[] {
  let acc = [...stored];
  const servers: AlbionServer[] = ["americas", "europe", "asia"];

  for (const srv of servers) {
    const sess = config.region_sessions?.[srv];
    const snap = regionSnapshots[srv];
    if (sess?.player_id && sess?.player_name) {
      const snapMatches = snap && snap.player_id === sess.player_id;
      acc = upsertSavedProfile(acc, {
        server: srv,
        playerId: sess.player_id,
        playerName: snapMatches ? snap.name : sess.player_name,
        guildName: snapMatches ? snap.guild_name : null,
        allianceName: snapMatches ? snap.alliance_name : null,
        mainWeaponId:
          (snapMatches ? snap.latest_equipment.MainHand?.Type : null) ??
          sess.player_main_weapon ??
          null,
        killFame: snapMatches ? snap.kill_fame : 0,
        lastUsedAtMs:
          srv === config.active_server ? Date.now() : Date.now() - 10_000,
      });
    }
  }

  // Legacy single-player config fallback if region_sessions is empty
  if (
    acc.length === 0 &&
    config.player_id?.trim() &&
    config.player_name?.trim()
  ) {
    const snap = regionSnapshots[config.active_server];
    acc = upsertSavedProfile(acc, {
      server: config.active_server,
      playerId: config.player_id.trim(),
      playerName: config.player_name.trim(),
      guildName: snap?.guild_name ?? null,
      allianceName: snap?.alliance_name ?? null,
      mainWeaponId:
        snap?.latest_equipment.MainHand?.Type ??
        config.player_main_weapon ??
        null,
      killFame: snap?.kill_fame ?? 0,
      lastUsedAtMs: Date.now(),
    });
  }

  return acc;
}
