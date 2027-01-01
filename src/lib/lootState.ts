import { isUnlockNotification, untradableLoot } from "./albionItems.ts";
import { cachedLootPrice, marketItemId, type LootPriceBook } from "./aodpCache.ts";
import { partyRowsFor } from "./party.ts";
import type { LiveLootHighlight, LiveSessionState } from "./session.ts";
import type { AlbionServer, LiveCombatPlayer, PartyLootFeedItem } from "../types/endurance";

const itemKey = (id: string, quality: number) => JSON.stringify([marketItemId(id), quality]);
const pickupKey = (id: string, quality: number, at: number, quantity: number) =>
  JSON.stringify([itemKey(id, quality), at, quantity]);

export function isMarketLoot(id: string) {
  return /^[A-Z0-9_]+(?:@[1-4])?$/.test(id) && !id.startsWith("ITEM_") &&
    !untradableLoot(id) && !isUnlockNotification(id);
}

export function matchCustody(
  session: LiveSessionState, members: LiveCombatPlayer[], feed: PartyLootFeedItem[], player: string,
) {
  const local = members.find(member => member.is_local) ??
    members.find(member => member.player_name.trim().toLowerCase() === player);
  if (!local || local.player_name.trim().toLowerCase() !== player || !session.startedAt || session.profileMismatch) return [];
  const matches = new Map<string, number>();
  for (const event of feed) {
    if (event.player_name !== local.player_name || event.picked_at_ms < session.startedAt) continue;
    const key = pickupKey(event.item_id, event.quality, event.picked_at_ms, event.quantity);
    matches.set(key, (matches.get(key) ?? 0) + 1);
  }
  return session.recentPickups.filter(item => {
    if (!item.pickedAtMs || !isMarketLoot(item.itemId)) return false;
    const key = pickupKey(item.itemId, item.quality, item.pickedAtMs, item.quantity);
    const count = matches.get(key) ?? 0;
    if (count === 0) return false;
    matches.set(key, count - 1);
    return true;
  });
}

function unitPrice(prices: LootPriceBook, server: AlbionServer, id: string, quality: number, fallback: number, now: number) {
  return isMarketLoot(marketItemId(id)) ? cachedLootPrice(prices, server, id, quality, now) ?? fallback : fallback;
}

export function selectPartyLoot(
  members: LiveCombatPlayer[], feed: PartyLootFeedItem[], server: AlbionServer, prices: LootPriceBook, now = Date.now(),
) {
  const price = (id: string, quality: number, fallback: number) => unitPrice(prices, server, id, quality, fallback, now);
  const rows = partyRowsFor(members.map(member => ({
    ...member,
    looted_items: member.looted_items.map(item => {
      const unit = price(item.item_id, item.quality, item.estimated_unit_value);
      return unit === item.estimated_unit_value ? item : { ...item, estimated_unit_value: unit };
    }),
  })));
  const memberPrices = new Map(rows.map(({ member }) => [member.player_name, new Map(
    member.looted_items.map(item => [itemKey(item.item_id, item.quality), item.estimated_unit_value]),
  )]));
  const liveFeed = feed.map(item => {
    const memberUnit = memberPrices.get(item.player_name)?.get(itemKey(item.item_id, item.quality));
    const unit = memberUnit ?? price(item.item_id, item.quality, item.unit_price);
    return unit === item.unit_price ? item : { ...item, unit_price: unit, total_price: unit * item.quantity };
  });

  return { rows, feed: liveFeed, partySilver: rows.reduce((sum, row) => sum + row.silver, 0) };
}

export function selectPersonalLoot(
  session: LiveSessionState, custody: readonly LiveLootHighlight[], server: AlbionServer, prices: LootPriceBook, now = Date.now(),
) {
  const value = (item: LiveLootHighlight) =>
    unitPrice(prices, server, item.itemId, item.quality, item.estimatedSilver / item.quantity, now) * item.quantity;
  const custodyIds = new Set(custody.map(item => item.id));
  const heldByItem = new Map<string, { quantity: number; silver: number }>();
  const heldBySource = new Map<string, { quantity: number; silver: number }>();
  let capturedCustody = 0;
  let custodySilver = 0;
  const add = (map: typeof heldByItem, key: string, item: LiveLootHighlight) => {
    const held = map.get(key) ?? { quantity: 0, silver: 0 };
    map.set(key, { quantity: held.quantity + item.quantity, silver: held.silver + item.estimatedSilver });
  };
  for (const item of custody) {
    capturedCustody += item.estimatedSilver;
    custodySilver += value(item);
    const key = itemKey(item.itemId, item.quality);
    add(heldByItem, key, item);
    add(heldBySource, key + item.source, item);
  }
  const reprice = (item: LiveLootHighlight) => ({ ...item, estimatedSilver: Math.round(value(item)) });
  const personalStacks = (items: LiveLootHighlight[], grouped?: typeof heldByItem) =>
    items.flatMap(item => {
      if (!grouped) return custodyIds.has(item.id) ? [] : [item];
      const key = itemKey(item.itemId, item.quality);
      const held = grouped.get(grouped === heldBySource ? key + item.source : key);
      if (!held) return [item];
      if (held.quantity >= item.quantity) return [];
      return [{ ...item, quantity: item.quantity - held.quantity,
        estimatedSilver: Math.max(0, item.estimatedSilver - held.silver) }];
    });

  // Resource stacks cover the session. For other items only the recent
  // pickups are available, so apply price deltas once per represented pickup.
  const aggregateResourceKeys = new Set(session.resources.map(item => itemKey(item.itemId, item.quality)));
  const recent = personalStacks(session.recentPickups);
  const resources = personalStacks(session.resources, session.resourcesGrouped === false ? undefined : heldByItem);
  const repricedResources = resources.map(reprice);
  const repricedRecent = recent.map(reprice);
  const delta = repricedResources.reduce((sum, item, i) => sum + item.estimatedSilver - resources[i].estimatedSilver, 0) +
    repricedRecent.reduce((sum, item, i) => aggregateResourceKeys.has(itemKey(item.itemId, item.quality))
      ? sum : sum + item.estimatedSilver - recent[i].estimatedSilver, 0);

  return {
    custody: custody.map(reprice), custodySilver,
    personal: {
      ...session,
      estimatedSilver: session.estimatedSilver - capturedCustody + delta,
      resources: repricedResources,
      recentPickups: repricedRecent,
      highlightedLoot: personalStacks(session.highlightedLoot, heldBySource).map(reprice),
    },
  };
}
