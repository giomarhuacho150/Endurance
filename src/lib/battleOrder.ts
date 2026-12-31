import { parseUtcDate } from "./i18n.ts";
import type { BattleGuildStat, BattleSideSummary, BattlePage, BattleScope, BattleSummaryItem } from "../types/endurance";

type DatedBattle = Pick<BattleSummaryItem, "id" | "start_time" | "end_time" | "total_fame">;
export type ZvzOrder = "fame" | "recent";

type Headline = Pick<BattleSummaryItem, "id" | "side_a" | "side_b" | "matchup_label"> & {
  guilds?: BattleGuildStat[];
};

export function representativeOrder(a: BattleGuildStat, b: BattleGuildStat) {
  return b.players - a.players || b.kills - a.kills || b.kill_fame - a.kill_fame ||
    (a.guild_name < b.guild_name ? -1 : a.guild_name > b.guild_name ? 1 : 0);
}

function representedSide(side: BattleSideSummary | null, guilds?: BattleGuildStat[]) {
  const alliance = side?.alliance_name;
  if (!side || !alliance || !guilds) return side;
  const candidates = guilds.filter(g => g.alliance_name?.toLowerCase() === alliance.toLowerCase() && g.guild_name);
  if (!candidates.length || candidates.length < side.guilds_count) return side;
  const name = candidates.sort(representativeOrder)[0].guild_name;
  if (name === side.primary_guild_name) return side;
  const label = "[" + alliance + "]" + (name.toLowerCase() === alliance.toLowerCase() ? "" : " " + name);
  return { ...side, primary_guild_name: name, label };
}

// Rust ranks the sides once. Keep the selected card on the same snapshot
// as its header even if the cached feed predates the detail response.
export function battleHeadline(battle: Headline, detail?: Headline | null) {
  // Compare the largest force represented on either side so a valid detail
  // whose top-ranked side has slightly fewer players than side_b (e.g. 22p/22k
  // vs 28p/18k) is accepted while a partial detail dropping a zerg is rejected.
  const detailTop = Math.max(detail?.side_a?.players ?? 0, detail?.side_b?.players ?? 0);
  const battleTop = Math.max(battle.side_a?.players ?? 0, battle.side_b?.players ?? 0);
  const snapshot = detail?.id === battle.id &&
    detailTop >= battleTop &&
    (detail.side_b || !battle.side_b || detailTop > battleTop)
    ? detail : battle;
  const a = representedSide(snapshot.side_a, snapshot.guilds);
  const b = representedSide(snapshot.side_b, snapshot.guilds);
  const label = a === snapshot.side_a && b === snapshot.side_b ? snapshot.matchup_label :
    [a?.label, b?.label].filter(Boolean).join(" vs ");
  return [a, b, label] as const;
}

export function battleTime(battle: DatedBattle) {
  return parseUtcDate(battle.end_time) ? battle.end_time : battle.start_time;
}

export interface BattleFeed {
  rows: BattleSummaryItem[];
  next: BattlePage | null;
}

function timestamp(battle: DatedBattle) {
  return parseUtcDate(battleTime(battle))?.getTime() ?? -Infinity;
}

// GameInfo offsets move while a user is reading. Keep a single set of IDs
// across both orders, and stop if a follow-up page only repeats prior rows.
export function mergeBattlePage(
  previous: BattleFeed | undefined,
  incoming: BattleSummaryItem[],
  scope: BattleScope,
  next: BattlePage | null,
  now = Date.now(),
): BattleFeed {
  const rows = new Map((previous?.rows ?? []).map(row => [row.id, row]));
  const known = new Set(rows.keys());
  for (const row of incoming) {
    if (!Number.isSafeInteger(row?.id) || row.id <= 0) continue;
    const old = rows.get(row.id);
    if (!old || timestamp(row) > timestamp(old) ||
        (timestamp(row) === timestamp(old) && (row.total_players > old.total_players ||
          (row.total_players === old.total_players && row.total_fame >= old.total_fame)))) {
      rows.set(row.id, old?.contains_player_guild ? { ...row, contains_player_guild: true } : row);
    }
  }
  let visible = [...rows.values()];
  if (scope === "zvz") {
    const fresh = visible.filter(row => now - timestamp(row) <= 42 * 60 * 60 * 1000);
    if (fresh.length || next?.fresh || previous?.next?.fresh) visible = fresh;
    // Five large battles can be distributed across several sparse pages.
    const strict = next?.strict || previous?.next?.strict || visible.filter(b => b.total_players >= 50).length >= 5;
    visible = visible.filter(b => b.total_players >= (strict ? 50 : 30));
    if (next && strict) next = { ...next, strict: true };
  }
  const exhausted = previous && !visible.some(row => !known.has(row.id));
  return { rows: visible, next: exhausted ? null : next };
}

export function matchesBattle(row: BattleSummaryItem, query: string) {
  const term = query.trim().toLowerCase();
  return !term || [String(row.id), row.matchup_label, ...row.guild_names, ...row.alliance_names]
    .some(field => field.toLowerCase().includes(term));
}

export function orderBattles<T extends DatedBattle>(list: readonly T[], scope: BattleScope, order: ZvzOrder): T[] {
  const fameFirst = scope === "zvz" && order === "fame";
  return list.map(battle => ({
    battle,
    time: timestamp(battle),
  })).sort((a, b) =>
    (fameFirst ? b.battle.total_fame - a.battle.total_fame : 0) ||
    b.time - a.time || b.battle.id - a.battle.id
  ).map(({ battle }) => battle);
}
