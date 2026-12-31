import { parseItemTier, untradableLoot } from "./albionItems.ts";
import type {
  LiveCombatPlayer, LiveLootedItem, NontradableTotal, PartyLootFeedItem, ZvzLoot, ZvzSnapshot,
} from "../types/endurance";

export function boundKind(id: string) {
  const clean = id.trim().split("@", 1)[0].toUpperCase();
  if (clean.endsWith("_SILVERBAG_NONTRADABLE")) return "bags";
  if (clean === "OVERGIVENTOMEMETA" || /_SKILLBOOK_.*NONTRADABLE$/.test(clean)) return "tomes";
  return null;
}

function addBound(total: NontradableTotal, item: LiveLootedItem) {
  const kind = boundKind(item.item_id);
  if (!kind) return false;
  total[kind] += item.quantity;
  if (kind === "bags") total.silver += item.nontradable_silver ?? 0;
  return true;
}

function personal(player_name: string): NontradableTotal {
  return { player_name, bags: 0, tomes: 0, silver: 0 };
}

export function personalLoot(members: LiveCombatPlayer[]) {
  const byPlayer = new Map<string, NontradableTotal>();
  for (const member of members) {
    const key = member.player_name.trim().toLowerCase();
    const total = byPlayer.get(key) ?? personal(member.player_name);
    for (const item of member.looted_items) addBound(total, item);
    if (total.bags || total.tomes) byPlayer.set(key, total);
  }
  return [...byPlayer.values()].sort((a, b) => b.silver - a.silver);
}

export interface OfficerRow {
  name: string;
  quantity: number;
  value: number;
  bound: NontradableTotal;
  combat: number;
  events: ZvzLoot[];
}

export function summarizeLoot(events: ZvzLoot[]) {
  const byName = new Map<string, OfficerRow>();
  const bound = personal("");
  let quantity = 0;
  let unpriced = 0;
  let value = 0;
  for (const item of events) {
    if ([item.looted_from, item.player_name, item.item_id, item.name_es, item.name_en]
      .some(value => /@MOB_/i.test(value ?? ""))) continue;
    const name = item.player_name.trim();
    const key = name.toLowerCase();
    let row = byName.get(key);
    if (!row) {
      row = { name, quantity: 0, value: 0, bound: personal(name), combat: 0, events: [] };
      byName.set(key, row);
    }
    row.events.push(item);
    if (item.looted_in_combat) row.combat++;
    if (addBound(row.bound, item)) {
      addBound(bound, item);
    } else if (!untradableLoot(item.item_id)) {
      const amount = item.estimated_unit_value * item.quantity;
      if (!item.estimated_unit_value) unpriced += item.quantity;
      row.value += amount;
      row.quantity += item.quantity;
      quantity += item.quantity;
      value += amount;
    }
  }
  const rows = [...byName.values()].sort((a, b) =>
    b.combat - a.combat || b.value - a.value || a.name.localeCompare(b.name));
  return { rows, quantity, value, bound, unpriced };
}

// Only the in-scope partition can cross into the audit or the payout roster.
// Mirror the party adapter's merged stacks and preserve the full, timed feed
// so a narrower audit window can recover the individual pickup quantities.
export function freezeOfficerLoot({ guild_loot }: Pick<ZvzSnapshot, "guild_loot">) {
  const { rows, value } = summarizeLoot(guild_loot);
  const feed: PartyLootFeedItem[] = [];
  const members: LiveCombatPlayer[] = rows.map((row) => {
    const stacks = new Map<string, LiveLootedItem>();
    for (const event of row.events) {
      const { item_id, name_es, name_en, enchantment, quality, quantity, timestamp_utc } = event;
      const price = untradableLoot(item_id) ? 0 : event.estimated_unit_value;
      const key = JSON.stringify([item_id, enchantment, quality]);
      const prior = stacks.get(key);
      stacks.set(key, {
        item_id, name_es, name_en, enchantment, quality,
        timestamp_utc: prior && Date.parse(prior.timestamp_utc) > Date.parse(timestamp_utc)
          ? prior.timestamp_utc : timestamp_utc,
        quantity: (prior?.quantity ?? 0) + quantity,
        estimated_unit_value: price || prior?.estimated_unit_value || 0,
        nontradable_silver: (prior?.nontradable_silver ?? 0) + (event.nontradable_silver ?? 0),
      });
      feed.push({
        id: String(feed.length), item_id, name_es, name_en, item_name: name_en,
        tier: parseItemTier(item_id), enchantment, quality, quantity, player_name: row.name,
        unit_price: price, total_price: price * quantity, timestamp: timestamp_utc,
        picked_at_ms: Date.parse(timestamp_utc),
      });
    }
    return {
      player_name: row.name, player_id: null, role: "unknown", is_leader: false,
      weapon_id: null, damage: 0, healing: 0, direct_silver: 0, estimated_silver: row.value,
      looted_items: [...stacks.values()],
    };
  });
  return { members, feed, silver: value, names: rows.map((row) => row.name) };
}
