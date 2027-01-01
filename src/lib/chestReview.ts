import {
  buildEnchantedItemId,
  canonicalItemId,
  cleanLootName,
  untradableLoot,
  isUnlockNotification,
  parseEnchantmentFromItemId,
} from "./albionItems.ts";
import { formatSilver, TEXT } from "./i18n.ts";
import type {
  AuditItemRecord,
  AuditReport,
  DeathLossEntry,
  Language,
  LiveCombatPlayer,
} from "../types/endurance";

/**
 * Resolves the canonical Albion icon ID for an audited chest/loot row.
 * Always preserves a verified `itemId` already produced by Rust or live capture,
 * falling back to an exact catalog lookup only when `itemId` is absent.
 */
export function resolveAuditIconId(
  itemId: string | null | undefined,
  itemName: string,
  enchantment: number,
  catalog: Record<string, string>,
): string {
  const direct = itemId?.trim() || "";
  if (direct) {
    const canonical = canonicalItemId(direct);
    if (canonical) {
      const ench = enchantment || parseEnchantmentFromItemId(canonical);
      return ench ? buildEnchantedItemId(canonical, ench) : canonical;
    }
  }
  const base = catalog[itemName] || "";
  return base ? buildEnchantedItemId(base, enchantment) : "";
}

export function lootOverview(members: LiveCombatPlayer[], includeDirect: boolean) {
  let silver = 0;
  let quantity = 0;
  let unpriced = 0;
  let direct = 0;
  for (const player of members) {
    if (includeDirect) direct += Math.max(0, player.direct_silver || 0);
    for (const item of player.looted_items) {
      if (item.quantity <= 0 || isUnlockNotification(item.item_id) || untradableLoot(item.item_id)) continue;
      quantity += item.quantity;
      if (item.estimated_unit_value > 0) silver += item.quantity * item.estimated_unit_value;
      else unpriced += item.quantity;
    }
  }
  return { silver: silver + direct, direct, quantity, unpriced, players: members.length };
}

export function auditKey(name: string) {
  return name.normalize("NFD").replace(/[\u0300-\u036f\u200b\ufeff]/g, "")
    .replace(/[’‘`]/g, "'").trim().replace(/\s+/g, " ").toLowerCase();
}

function byPlayer<T extends { player_name: string }>(entries: T[]) {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = auditKey(entry.player_name);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

export function reviewPlayers(report: AuditReport) {
  const names = new Map<string, string>();
  for (const row of [...report.players, ...report.suspicious_withdrawals])
    names.set(auditKey(row.player_name), row.player_name);
  const items = byPlayer(report.items);
  const players = new Map(report.players.map(p => [auditKey(p.player_name), p]));
  const withdrawals = byPlayer(report.suspicious_withdrawals);
  const standalone = report.chest_only || report.merge_summary.total_raw_events === 0;
  return Array.from(names, ([key, name]) => {
    const player = players.get(key);
    const moves = withdrawals.get(key) ?? [];
    const withdrawn = moves.reduce((n, w) => n + w.net_withdrawn, 0);
    const pendingWithdrawals = moves.reduce((n, w) => n + (w.clearing_sweep ? 0 : w.net_withdrawn), 0);
    // Standalone logs carry net withdrawals in both the warnings and items.
    const missing = standalone ? 0 : player?.total_missing ?? 0;
    const lost = player?.total_lost_on_death ?? 0;
    const records = items.get(key) ?? [];
    const deposited = records.reduce((sum, item) => sum + item.quantity_deposited, 0);
    // Use net item deposits, including unmatched chest entries. Resolutions
    // and combat losses settle obligations without depositing any silver.
    const depositedSilver = records.reduce((sum, item) =>
      sum + item.quantity_deposited * (item.estimated_unit_value ?? 0), 0);
    const missingSilver = records.reduce((sum, item) =>
      sum + (item.clearing_sweep ? 0 : item.estimated_missing_value ?? 0), 0);
    const resolved = player?.total_resolved ?? 0;
    const clearingOnly =
      missing === 0 &&
      withdrawn > 0 &&
      moves.every((w) => Boolean(w.clearing_sweep)) &&
      records.every((item) => !item.quantity_missing || Boolean(item.clearing_sweep));
    const status: 0 | 1 | 2 | 3 = clearingOnly
      ? 3
      : missing || withdrawn
        ? 0
        : lost
          ? 1
          : 2;
    return {
      key, name, deposited, depositedSilver, missing, missingSilver, withdrawn, pendingWithdrawals, lost, resolved, clearingOnly,
      items: records, withdrawals: standalone ? [] : moves,
      status,
    };
  }).sort((a, b) => {
    if (a.status === 0 && b.status === 0) {
      return b.missingSilver - a.missingSilver ||
        (b.missing + b.pendingWithdrawals) - (a.missing + a.pendingWithdrawals);
    }
    if (a.status === 0 || b.status === 0) return a.status === 0 ? -1 : 1;
    return b.depositedSilver - a.depositedSilver || b.deposited - a.deposited;
  });
}

export type PlayerReview = ReturnType<typeof reviewPlayers>[number];

export function auditRows(rows: PlayerReview[], filter: boolean | "delivered") {
  if (filter === "delivered") {
    return rows.filter(row => row.deposited > 0 && !row.missing && !row.pendingWithdrawals && !row.clearingOnly);
  }
  return filter ? rows.filter(row => row.missing + row.pendingWithdrawals > 0) : rows;
}

export function itemName(item: { item_name: string; enchantment: number }) {
  const name = cleanLootName(item.item_name);
  return item.enchantment && !name.endsWith("." + item.enchantment)
    ? name + " ." + item.enchantment
    : name;
}

export function withdrawalLabel(count: number, language: Language) {
  return TEXT[language].chestWithdrew.replace("{count}", formatSilver(count, language));
}

export function playerSummary(row: PlayerReview, es: boolean) {
  return [
    row.deposited > 0 || !row.clearingOnly
      ? (es ? "Depositado " : "Deposited ") + row.deposited
      : "",
    row.missing && (es ? "Falta " : "Missing ") + row.missing,
    row.withdrawn &&
      (row.clearingOnly
        ? (es ? "Vaciado de cofre " : "Chest clearing ") + row.withdrawn
        : withdrawalLabel(row.withdrawn, es ? "es" : "en")),
    row.lost && (es ? "Perdido " : "Lost ") + row.lost,
    row.resolved && (es ? "Devuelto " : "Returned ") + row.resolved,
  ].filter(Boolean).join(" · ");
}

// Preserve clipboard order. Only identical lines overlap between Albion pages.
export function appendChestPage(previous: string, page: string) {
  const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const rows = lines(previous);
  const seen = new Map<string, number>();
  for (const row of rows) seen.set(row, (seen.get(row) ?? 0) + 1);
  for (const row of lines(page)) {
    const count = seen.get(row) ?? 0;
    if (count) seen.set(row, count - 1);
    else rows.push(row);
  }
  return rows.join("\n");
}

export function addCombatLoss(
  deaths: DeathLossEntry[],
  item: Pick<
    AuditItemRecord,
    "player_name" | "item_id" | "item_name" | "enchantment" | "quality" | "quantity_missing"
  >,
): DeathLossEntry[] {
  if (item.quantity_missing <= 0) return deaths;
  return [
    ...deaths,
    {
      player: item.player_name,
      item_id: item.item_id,
      item_name: item.item_name,
      enchantment: item.enchantment,
      quality: item.quality,
      quantity: item.quantity_missing,
      kill_event_id: null,
    },
  ];
}

export function matchesCombatLoss(
  loss: DeathLossEntry,
  item: Pick<
    AuditItemRecord,
    "player_name" | "item_id" | "item_name" | "enchantment" | "quality"
  >,
): boolean {
  if (auditKey(loss.player) !== auditKey(item.player_name)) {
    return false;
  }
  if ((loss.enchantment ?? 0) !== (item.enchantment ?? 0)) {
    return false;
  }
  const lossQuality = loss.quality ?? null;
  const itemQuality = item.quality ?? null;
  if (lossQuality !== null && itemQuality !== null && lossQuality !== itemQuality) {
    return false;
  }
  const lossId = loss.item_id?.trim().toUpperCase();
  const itemId = item.item_id?.trim().toUpperCase();
  if (lossId && itemId) {
    return lossId === itemId;
  }
  return auditKey(loss.item_name) === auditKey(item.item_name);
}

export function removeCombatLoss(
  deaths: DeathLossEntry[],
  item: Pick<
    AuditItemRecord,
    "player_name" | "item_id" | "item_name" | "enchantment" | "quality"
  >,
): DeathLossEntry[] {
  return deaths.filter((loss) => !matchesCombatLoss(loss, item));
}

export function deliveryLabel(items: AuditItemRecord[], es: boolean) {
  let delivered = 0, expected = 0, extra = 0;
  for (const item of items) {
    const due = Math.max(0, item.quantity_looted - (item.quantity_resolved || 0) - (item.quantity_lost_on_death || 0));
    expected += due;
    delivered += Math.min(due, item.quantity_deposited);
    extra += Math.max(0, item.quantity_deposited - due);
  }
  const state = delivered === expected ? (es ? "Completo" : "Complete")
    : delivered ? (es ? "Parcial" : "Partial") : (es ? "Pendiente" : "Pending");
  return [
    expected && state + " " + delivered + "/" + expected,
    extra && (es ? "Sobrante/no registrado +" : "Extra/unrecorded +") + extra,
  ].filter(Boolean).join(" · ");
}
