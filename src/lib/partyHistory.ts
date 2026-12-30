import type { CombatLootLiveUpdate, LiveCombatPlayer, PartyLootFeedItem } from "../types/pandora";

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

// A party can survive many rotations of the 80-entry capture buffer. Only
// extend it across an observed overlap, and only for the same roster members.
type PartyHistory = { feed: PartyLootFeedItem[]; first: number | null };
let history: PartyHistory = { feed: [], first: null };
let started: number | null = null;
let roster = "";
let visible = 0;

function samePickup(a: PartyLootFeedItem, b: PartyLootFeedItem) {
  return a.id === b.id && a.picked_at_ms === b.picked_at_ms;
}

function unchanged(a: PartyLootFeedItem, b: PartyLootFeedItem) {
  return samePickup(a, b) && a.player_name === b.player_name && a.item_id === b.item_id &&
    a.quantity === b.quantity && a.quality === b.quality && a.unit_price === b.unit_price &&
    a.total_price === b.total_price && a.name_es === b.name_es && a.name_en === b.name_en;
}

export function observeParty(snapshot: CombatLootLiveUpdate): PartyHistory {
  const members = snapshot.in_party ? snapshot.party_members : [];
  const feed = snapshot.in_party ? snapshot.party_loot_feed ?? [] : [];
  const nextRoster = JSON.stringify(members.map(m => [m.player_name, m.player_id]));
  const sameSession = started === snapshot.party_started_at_ms;
  if (sameSession && nextRoster === roster && visible === feed.length &&
      feed.every((event, i) => unchanged(event, history.feed[i]))) return history;

  const oldest = feed[feed.length - 1];
  const overlap = oldest && sameSession
    ? history.feed.findIndex(event => samePickup(oldest, event))
    : -1;
  let combined = feed;
  if (overlap >= 0) {
    const names = new Set(members.map(m => m.player_name.toLowerCase()));
    const older = history.feed.slice(overlap + 1)
      .filter(event => names.has(event.player_name.toLowerCase()));
    combined = [...feed, ...older].slice(0, 4096);
  }
  const first = overlap >= 0 && nextRoster === roster
    ? history.first ?? firstPartyPickup(members, combined)
    : firstPartyPickup(members, combined);
  started = snapshot.party_started_at_ms;
  roster = nextRoster;
  visible = feed.length;
  history = { feed: combined, first };
  return history;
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
    if (!(event.picked_at_ms >= start)) continue;
    const k = key(event.player_name, event.item_id, event.quality);
    picked.set(k, (picked.get(k) ?? 0) + event.quantity);
  }
  return members.map((member) => ({
    ...member,
    looted_items: member.looted_items.flatMap((item) => {
      if (!(Date.parse(item.timestamp_utc) >= start)) return [];
      const confirmed = picked.get(
        key(member.player_name, item.item_id, item.quality),
      );
      const quantity = Math.min(item.quantity, confirmed ?? 0);
      if (quantity <= 0) return [];
      const personal = item.nontradable_silver;
      return [{
        ...item, quantity,
        ...(personal ? { nontradable_silver: Math.round(personal / item.quantity * quantity) } : {}),
      }];
    }),
  }));
}
