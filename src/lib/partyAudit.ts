import { api } from "./tauri";
import type { ReceiptMissingPlayer } from "./splitReceipt";
import type {
  AuditReport,
  ChestParseResult,
  DeathLossEntry,
  ExternalLootEvent,
  Language,
  LiveCombatPlayer,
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
