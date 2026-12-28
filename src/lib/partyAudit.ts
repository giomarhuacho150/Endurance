import { api } from "./tauri";
import type { ReceiptMissingPlayer } from "./splitReceipt";
import type {
  AuditReport,
  ChestParseResult,
  CombatLootLiveUpdate,
  DeathLossEntry,
  ExternalLootEvent,
  Language,
  LiveCombatPlayer,
  PartyLootFeedItem,
  ManualResolution,
} from "../types/pandora";

export interface PartyAuditSource {
  members: LiveCombatPlayer[];
  deaths: DeathLossEntry[];
  resolutions: ManualResolution[];
  guild: string[];
}

// Only the audit's pending returns travel to the receipt. Neither the roster
// nor the agreed chest amount can be replaced by names or prices from a log.
export function auditPendingReturns(
  report: AuditReport,
  members: LiveCombatPlayer[],
) {
  const returns = new Map<string, ReceiptMissingPlayer>();
  const party = new Set(members.map((p) => p.player_name.toLowerCase()));
  for (const player of report.players) {
    if (party.size && !party.has(player.player_name.toLowerCase())) continue;
    if (!player.total_missing) continue;
    returns.set(player.player_name.toLowerCase(), {
      playerName: player.player_name,
      missingCount: player.total_missing,
      missingSilver: player.estimated_missing_silver,
    });
  }
  // With no loot batches, Rust already includes net withdrawals in total_missing.
  if (report.merge_summary.total_raw_events > 0) {
    for (const withdrawal of report.suspicious_withdrawals) {
      const key = withdrawal.player_name.toLowerCase();
      if (!party.has(key)) continue;
      const row = returns.get(key) ?? {
        playerName: withdrawal.player_name,
        missingCount: 0,
        missingSilver: 0,
      };
      row.missingCount += withdrawal.net_withdrawn;
      returns.set(key, row);
    }
  }
  return Array.from(returns.values());
}

// The catalog can append " .3" for display. Albion logs carry enchantment
// in a separate column, as does the audit engine's identity key.
function baseName(name: string, enchantment: number) {
  return enchantment && name.endsWith(" ." + enchantment)
    ? name.slice(0, -3)
    : name;
}

export function reviewPartyChest(
  parsed: ChestParseResult,
  { members, deaths, resolutions, guild }: PartyAuditSource,
  language: Language,
) {
  const source = language === "es" ? "En vivo" : "Live";
  const spanish = (parsed.detected_language ?? language) === "es";
  const events: ExternalLootEvent[] = members.flatMap((member) =>
    member.looted_items.map((item) => ({
      player: member.player_name,
      player_guild: null,
      player_alliance: null,
      timestamp: item.timestamp_utc,
      epoch_secs: null,
      item_id: item.item_id,
      item_name: baseName(
        spanish ? item.name_es : item.name_en,
        item.enchantment,
      ),
      enchantment: item.enchantment,
      quantity: item.quantity,
      estimated_value: item.estimated_unit_value,
      looted_from: null,
      caller_source: source,
    })),
  );
  return api.runAudit({
    caller_batches: events.length ? [{ caller_name: source, events }] : [],
    chest_entries: parsed.entries.map((entry) => ({
      ...entry,
      item_name: baseName(entry.item_name, entry.enchantment),
    })),
    death_losses: deaths,
    resolutions,
    guild_members: guild,
    price_overrides: {},
    dedupe_window_secs: 5,
  });
}

export const auditPeriods = [
  [
    "session",
    "Desde inicio de sesión (1er ítem)",
    "From session start (first item)",
  ],
  ["30", "Últimos 30 min", "Last 30 min"],
  ["60", "Última 1 h", "Last hour"],
  ["90", "Última 1 h 30 min", "Last 1 h 30 min"],
  ["120", "Últimas 2 h", "Last 2 hours"],
  ["180", "Últimas 3 h", "Last 3 hours"],
  ["all", "Todo el registro", "Full log"],
  ["manual", "Hora exacta UTC...", "Exact UTC time..."],
] as const;
export type AuditPeriod = (typeof auditPeriods)[number][0];
export type AuditWindow = {
  period: AuditPeriod;
  time: string;
  first: number | null;
};

export function firstPartyPickup(
  members: LiveCombatPlayer[],
  feed: PartyLootFeedItem[],
) {
  let earliest = Infinity;
  for (const event of feed) {
    if (event.picked_at_ms > 0)
      earliest = Math.min(earliest, event.picked_at_ms);
  }
  for (const member of members)
    for (const item of member.looted_items) {
      const t = Date.parse(item.timestamp_utc);
      if (Number.isFinite(t)) earliest = Math.min(earliest, t);
    }
  return Number.isFinite(earliest) ? earliest : null;
}

// The live feed is newest first and rolls over. Keep a bounded, immutable
// history for the current party. No overlapping pickup means a new group or
// a discontinuity, so we must not carry observations across that boundary.
type PartyHistory = { feed: PartyLootFeedItem[]; first: number | null };
let history: PartyHistory = { feed: [], first: null };

export function observeParty(snapshot: CombatLootLiveUpdate): PartyHistory {
  const feed = snapshot.in_party ? (snapshot.party_loot_feed ?? []) : [];
  if (!feed.length) {
    if (history.feed.length) history = { feed: [], first: null };
    return history;
  }
  const last = history.feed[0];
  const overlap = last
    ? feed.findIndex(
        (e) => e.id === last.id && e.picked_at_ms === last.picked_at_ms,
      )
    : -1;
  if (
    overlap === 0 &&
    feed.every((e, i) => e.player_name === history.feed[i]?.player_name)
  )
    return history;
  const first =
    overlap < 0
      ? firstPartyPickup(snapshot.party_members, feed)
      : history.first;
  history = {
    feed:
      overlap < 0
        ? feed
        : [...feed, ...history.feed.slice(feed.length - overlap)].slice(
            0,
            4096,
          ),
    first,
  };
  return history;
}

// Manual times go directly to SinceUtc, including its previous-day rollover.
// For half-hour windows use the parser's log anchor, never the desktop clock.
export async function parseAuditLog(
  raw: string,
  { period, time, first }: AuditWindow,
) {
  switch (period) {
    case "all":
      return api.parseChestLog(raw, { mode: "all" });
    case "session":
      return api.parseChestLog(
        raw,
        first === null
          ? { mode: "all" }
          : {
              mode: "since_utc",
              time: new Date(Math.floor(first / 60000) * 60000).toISOString(),
            },
      );
    case "manual":
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("HH:MM UTC");
      return api.parseChestLog(raw, { mode: "since_utc", time });
    case "30":
    case "90": {
      const full = await api.parseChestLog(raw, { mode: "all" });
      const latest = full.time_filter?.latest_entry_utc;
      if (!latest) return full;
      const start =
        Date.parse(latest.replace(" ", "T") + "Z") - Number(period) * 60000;
      return api.parseChestLog(raw, {
        mode: "since_utc",
        time: new Date(start).toISOString(),
      });
    }
    default:
      return api.parseChestLog(raw, {
        mode: "last_hours",
        hours: Number(period) / 60,
      });
  }
}

// The roster merges repeated drops, retaining only their latest timestamp.
// For a short window count confirmed pickups within it, capped by the roster.
// An unfiltered review always uses the complete authoritative totals.
export function pickupsSince(
  members: LiveCombatPlayer[],
  feed: PartyLootFeedItem[],
  start: number,
) {
  if (!Number.isFinite(start)) return members;
  const picked = new Map<string, number>();
  const key = (player: string, id: string, q: number) =>
    JSON.stringify([player.toLowerCase(), id, q]);
  for (const event of feed) {
    if (event.picked_at_ms < start) continue;
    const k = key(event.player_name, event.item_id, event.quality);
    picked.set(k, (picked.get(k) ?? 0) + event.quantity);
  }
  return members.map((member) => ({
    ...member,
    looted_items: member.looted_items.flatMap((item) => {
      if (Date.parse(item.timestamp_utc) < start) return [];
      const confirmed = picked.get(
        key(member.player_name, item.item_id, item.quality),
      );
      const quantity = Math.min(item.quantity, confirmed ?? item.quantity);
      return quantity > 0 ? [{ ...item, quantity }] : [];
    }),
  }));
}
