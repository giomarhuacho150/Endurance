import { chestItem } from "./chestLog.ts";
import { auditKey } from "./chestReview.ts";
import { api } from "./tauri.ts";
import type { ReceiptMissingPlayer } from "./splitReceipt.ts";
import type {
  AuditReport,
  ChestDetectedWindow,
  ChestParseResult,
  DeathLossEntry,
  ExternalLootEvent,
  Language,
  LiveCombatPlayer,
  ManualResolution,
} from "../types/endurance";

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
  const party = new Set(members.map((p) => auditKey(p.player_name)));
  const standalone = report.chest_only || report.merge_summary.total_raw_events === 0;
  for (const player of report.players) {
    const key = auditKey(player.player_name);
    if (party.size && !party.has(key)) continue;
    if (!player.total_missing) continue;
    if (standalone) {
      const playerMissingItems = report.items.filter(
        (i) => auditKey(i.player_name) === key && i.quantity_missing > 0,
      );
      if (
        playerMissingItems.length > 0 &&
        playerMissingItems.every((i) => Boolean(i.clearing_sweep))
      ) {
        continue;
      }
    }
    returns.set(key, {
      playerName: player.player_name,
      missingCount: player.total_missing,
      missingSilver: player.estimated_missing_silver,
    });
  }
  // With no loot batches, Rust already includes net withdrawals in total_missing.
  if (!standalone) {
    for (const withdrawal of report.suspicious_withdrawals) {
      if (withdrawal.clearing_sweep) continue;
      const key = auditKey(withdrawal.player_name);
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

export async function reviewPartyChest(
  parsed: ChestParseResult,
  { members, deaths, resolutions, guild }: PartyAuditSource,
  language: Language,
  tolerance = 120,
) {
  if (!parsed.entries.length) return undefined;
  const source = language === "es" ? "En vivo" : "Live";
  const spanish = (parsed.detected_language ?? language) === "es";
  // Pages can be copied in either language, including without a header.
  // Use only exact, unambiguous aliases supplied by the live capture.
  const aliases = new Map<string, string | null>();
  const aliasKey = (player: string, name: string, level: number) =>
    JSON.stringify([auditKey(player ?? ""), auditKey(name), level]);
  const liveItem = (item: LiveCombatPlayer["looted_items"][number]) =>
    chestItem((spanish ? item.name_es : item.name_en) || item.name_en || item.name_es || item.item_id,
      item.enchantment || Number(item.item_id?.match(/@(\d)$/)?.[1] ?? 0));
  for (const member of members) {
    for (const item of member.looted_items) {
      const target = liveItem(item);
      const tier = item.item_id?.match(/^T[1-8]/i)?.[0];
      for (const raw of [item.name_en, item.name_es, item.item_id]) {
        if (!raw) continue;
        const name = chestItem(raw, target.enchantment).item_name;
        const bare = name.replace(/^T[1-8]\s+/i, "").replace(/\s+T[1-8]$/i, "");
        const variants = new Set([name, bare]);
        if (tier) {
          const short = bare.replace(/^(adept|expert|master|grandmaster|elder)['’]s\s+/i, "")
            .replace(/ del (iniciado|adepto|experto|maestro|gran maestro|anciano)$/i, "");
          for (const label of [bare, short]) {
            variants.add(tier + " " + label);
            variants.add(label + " " + tier);
          }
        }
        for (const variant of variants) {
          for (const owner of [member.player_name, ""]) {
            const key = aliasKey(owner, variant, target.enchantment);
            aliases.set(key, aliases.has(key) && aliases.get(key) !== target.item_name ? null : target.item_name);
          }
        }
      }
    }
  }
  const events: ExternalLootEvent[] = members.flatMap((member) =>
    member.looted_items.map((item) => ({
      player: member.player_name,
      player_guild: null,
      player_alliance: null,
      timestamp: item.timestamp_utc,
      epoch_secs: null,
      item_id: item.item_id,
      ...liveItem(item),
      quality: item.quality,
      quantity: item.quantity,
      estimated_value: item.estimated_unit_value,
      looted_from: null,
      caller_source: source,
    })),
  );
  return api.runAudit({
    caller_batches: events.length ? [{ caller_name: source, events }] : [],
    chest_entries: parsed.entries.map(entry => {
      const item = chestItem(entry.item_name, entry.enchantment);
      const name = aliases.get(aliasKey(entry.player, item.item_name, item.enchantment));
      return { ...entry, ...item, item_name: name ?? item.item_name };
    }),
    death_losses: deaths,
    resolutions,
    guild_members: guild,
    price_overrides: {},
    dedupe_window_secs: 5,
    tolerance_secs: tolerance,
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

const SHORT_MONTHS_ES = [
  "ene",
  "feb",
  "mar",
  "abr",
  "may",
  "jun",
  "jul",
  "ago",
  "sep",
  "oct",
  "nov",
  "dic",
] as const;

const SHORT_MONTHS_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function parseWindowUtcMs(stamp: string): number {
  return Date.parse(stamp.replace(" ", "T") + "Z");
}

// All detected windows survive filtering and retain seconds. The summary
// rounds to minutes, which would flag fresh deposits in the same minute.
export function chestLogIsStale(windows: readonly ChestDetectedWindow[], pickupMs: number | null) {
  if (!pickupMs || !Number.isFinite(pickupMs)) return false;
  let latest = 0;
  for (const window of windows) {
    const end = parseWindowUtcMs(window.end_utc);
    if (end > latest) latest = end;
  }
  return latest > 0 && latest < Math.floor(pickupMs / 1000) * 1000;
}

/**
 * Selects the best automatically detected chest window on paste:
 * - When opened from a live/recorded party session, matches the deposit burst
 *   nearest to that session's UTC timeframe (within 6h).
 * - Otherwise follows Rust's recommended main deposit burst (excluding post-run
 *   bulk clearing sweeps and stray unrelated-day deposits).
 */
export function pickAutoDetectedWindow(
  windows: readonly ChestDetectedWindow[],
  recommendedId: string | null | undefined,
  sessionStartMs: number | null,
  sessionEndMs?: number | null,
): ChestDetectedWindow | null {
  if (!windows.length) return null;
  const depositBursts = windows.filter((w) => w.kind === "deposit_burst");
  if (!depositBursts.length) {
    return windows.find((w) => w.id === recommendedId) ?? windows[windows.length - 1] ?? null;
  }

  if (sessionStartMs !== null && Number.isFinite(sessionStartMs)) {
    const endAnchor =
      sessionEndMs !== undefined && sessionEndMs !== null && Number.isFinite(sessionEndMs)
        ? Math.max(sessionStartMs, sessionEndMs)
        : sessionStartMs;
    const minWindow = sessionStartMs - 15 * 60_000;
    const maxWindow = endAnchor + 90 * 60_000;
    const maxDistMs = 6 * 3600_000;

    let best: { win: ChestDetectedWindow; dist: number } | null = null;
    for (const win of depositBursts) {
      const start = parseWindowUtcMs(win.start_utc);
      const end = parseWindowUtcMs(win.end_utc);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      const dist =
        end >= minWindow && start <= maxWindow
          ? 0
          : start > maxWindow
            ? start - maxWindow
            : minWindow - end;
      if (dist > maxDistMs) continue;
      if (
        !best ||
        dist < best.dist ||
        (dist === best.dist && win.depositor_count > best.win.depositor_count) ||
        (dist === best.dist &&
          win.depositor_count === best.win.depositor_count &&
          win.end_utc > best.win.end_utc)
      ) {
        best = { win, dist };
      }
    }
    if (best) return best.win;
  }

  if (recommendedId) {
    const match = windows.find((w) => w.id === recommendedId);
    if (match) return match;
  }

  const maxDepositors = Math.max(...depositBursts.map((w) => w.depositor_count));
  const main = depositBursts.filter((w) =>
    maxDepositors >= 3
      ? w.depositor_count >= 2 &&
        (w.depositor_count * 2 >= maxDepositors || w.depositor_count >= 3)
      : maxDepositors === 2
        ? w.depositor_count === 2
        : true,
  );
  const pool = main.length ? main : depositBursts;
  return [...pool].sort(
    (a, b) =>
      b.end_utc.localeCompare(a.end_utc) ||
      b.depositor_count - a.depositor_count ||
      b.total_deposits - a.total_deposits,
  )[0] ?? null;
}

export function formatWindowClockRange(
  startUtc: string,
  endUtc: string,
  language: Language,
): { dateLabel: string; timeRange: string } {
  const sm = startUtc.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
  const em = endUtc.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
  if (!sm) return { dateLabel: "", timeRange: startUtc };
  const monthIdx = Math.max(0, Math.min(11, Number(sm[2]) - 1));
  const day = Number(sm[3]);
  const dateLabel =
    language === "es"
      ? `${day} ${SHORT_MONTHS_ES[monthIdx]}`
      : `${SHORT_MONTHS_EN[monthIdx]} ${day}`;
  const startHHMM = sm[4];
  const endHHMM = em?.[4] ?? startHHMM;
  const timeRange = startHHMM === endHHMM ? startHHMM : `${startHHMM}–${endHHMM}`;
  return { dateLabel, timeRange };
}

export function formatDetectedWindowLabel(
  win: ChestDetectedWindow,
  language: Language,
): string {
  const es = language === "es";
  const { dateLabel, timeRange } = formatWindowClockRange(
    win.start_utc,
    win.end_utc,
    language,
  );
  if (win.kind === "clearing_sweep") {
    const actor = win.primary_player ? ` · ${win.primary_player}` : "";
    return `${es ? "Vaciado" : "Cleared"} · ${timeRange}${actor} (-${win.total_withdrawals})`;
  }
  if (win.kind === "withdrawal_only") {
    return `${es ? "Retiros" : "Withdrawals"} · ${dateLabel} · ${timeRange} (-${win.total_withdrawals})`;
  }
  const players =
    win.depositor_count > 0 ? win.depositor_count : win.player_count;
  const unit = es ? "jug." : players === 1 ? "pl." : "pl.";
  return `${dateLabel} · ${timeRange} UTC · ${players} ${unit}`;
}

export function isValidUtcRangeInput(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return (
    /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(trimmed) ||
    /^\d{4}-\d{2}-\d{2}[ T]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(trimmed)
  );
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
