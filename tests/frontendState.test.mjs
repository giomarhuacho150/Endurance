import test from "node:test";
import assert from "node:assert/strict";
import {
  cachedLootPrice, createPriceCache, marketKey, publishLootPrices, readLootPrices,
} from "../src/lib/aodpCache.ts";
import { quoteSide } from "../src/lib/marketQuotes.ts";
import { formatClock, formatRecordedClock } from "../src/lib/clock.ts";
import { personalProfit, shiftMonth, utcMonth } from "../src/lib/farmingMonth.ts";
import { matchCustody, selectPartyLoot, selectPersonalLoot } from "../src/lib/lootState.ts";
import { createIdleLiveSession, sessionEconomy } from "../src/lib/session.ts";

const now = Date.parse("2027-01-01T00:05:00Z");
const itemId = "T4_BAG";
const pickup = { id: "local-1", itemId, quality: 1, quantity: 2, estimatedSilver: 200, pickedAtMs: now };
const event = {
  id: "party-1", item_id: itemId, player_name: "Ana", quality: 1, quantity: 2,
  picked_at_ms: now, unit_price: 100, total_price: 200,
};
const member = {
  player_name: "Ana", is_local: true, direct_silver: 0, damage: 0, healing: 0,
  looted_items: [{ item_id: itemId, quality: 1, quantity: 2, estimated_unit_value: 100 }],
};
const session = { ...createIdleLiveSession(), startedAt: now - 60_000,
  estimatedSilver: 200, recentPickups: [pickup], highlightedLoot: [pickup] };
const quote = {
  city: "Bridgewatch", quality: 1, sell_price_min: 150, sell_price_min_date: "2027-01-01T00:00:00",
  buy_price_max: 500, buy_price_max_date: "2026-12-29T00:00:00",
};

test("table, player detail, Individual and live feed share quantities and react to a quote", () => {
  const versions = [[new Map(), 100]];
  publishLootPrices({ server: "europe", items: [{ item_id: itemId, quality: 1, quotes: [quote] }] }, now);
  versions.push([readLootPrices(), 150]);
  for (const [prices, unit] of versions) {
    const party = selectPartyLoot([member], [event], "europe", prices, now);
    const personal = selectPersonalLoot(session, [], "europe", prices, now).personal;
    const table = party.rows[0];
    const modal = table.member.looted_items[0];
    assert.deepEqual([table.quantity, modal.quantity, personal.recentPickups[0].quantity, party.feed[0].quantity],
      [2, 2, 2, 2]);
    assert.deepEqual([table.silver, modal.quantity * modal.estimated_unit_value,
      sessionEconomy(personal).net, party.feed[0].total_price, party.partySilver], Array(5).fill(unit * 2));
  }
});

test("AODP TTL, normalized key, concurrent deduplication and fallback on failure", async () => {
  let clock = 0;
  let loads = 0;
  const cache = createPriceCache(() => clock);
  const a = marketKey(" EUROPE ", " t4_bag ", 1, " Fort  Sterling ");
  const b = marketKey("europe", "T4_BAG", 1, "fort sterling");
  assert.equal(a, b);
  assert.notEqual(a, marketKey("asia", "T4_BAG", 1, "fort sterling"));
  assert.notEqual(a, marketKey("europe", "T4_BAG", 2, "fort sterling"));
  const load = async () => { loads++; return 150; };
  const first = cache.get(a, load, 10);
  assert.equal(first, cache.get(b, load, 10, true));
  assert.equal(await first, 150);
  clock = 9;
  assert.equal(await cache.get(b, load, 10), 150);
  assert.equal(loads, 1);
  clock = 10;
  assert.equal(await cache.get(a, async () => { throw Error("429"); }, 10), 150);
  assert.equal(await cache.get(a, async () => 0, 10, false, value => value > 0), 150);
  assert.equal(await cache.get(a, async () => 160, 10), 160);
  assert.equal(quoteSide(quote, true, now).stale, false);
  assert.equal(quoteSide(quote, false, now).stale, true);
  publishLootPrices({ server: "asia", items: [{ item_id: itemId, quality: 1, quotes: [quote] }] }, now);
  assert.equal(cachedLootPrice(readLootPrices(), "asia", itemId, 1, now), 150);
  assert.equal(cachedLootPrice(readLootPrices(), "asia", itemId, 1, now + 86_400_000), undefined);
});

test("only matched local party pickups leave Individual and remain traceable as custody", () => {
  const own = { ...pickup, id: "local-2", pickedAtMs: now + 1, quantity: 1, estimatedSilver: 100 };
  const mixed = { ...session, estimatedSilver: 300, recentPickups: [own, pickup] };
  const custody = matchCustody(mixed, [member], [{ ...event, player_name: "Beto" }, event], "ana");
  assert.deepEqual(custody.map(item => item.id), [pickup.id]);
  const result = selectPersonalLoot(mixed, custody, "europe", new Map());
  assert.deepEqual(result.personal.recentPickups.map(item => item.id), [own.id]);
  assert.equal(sessionEconomy(result.personal).net, 100);
  assert.equal(result.custodySilver, 200);
  assert.equal(result.custody[0].id, pickup.id);
});

test("historical profit uses UTC pickup days and excludes custody exactly once", () => {
  const december = utcMonth(Date.parse("2027-01-01T00:05:00+01:00"));
  const january = shiftMonth(december, 1);
  const days = { "2026-12-31": { custody: 200, wallet: -25 }, "2027-01-01": { custody: 100, wallet: 15 } };
  assert.equal(december, "2026-12");
  assert.equal(january, "2027-01");
  assert.equal(shiftMonth(january, -1), december);
  assert.deepEqual(personalProfit(300, days, december), { custody: 200, net: 75 });
  assert.deepEqual(personalProfit(100, days, january), { custody: 100, net: 15 });
  assert.deepEqual(personalProfit(400, days), { custody: 300, net: 90 });
});

test("24-hour clock formats midnight, afternoon and end of day consistently", () => {
  for (const time of ["00:05", "13:45", "23:59"]) {
    assert.equal(formatClock(new Date("2027-01-01T" + time + ":12Z"), { utc: true }), time);
    assert.equal(formatClock(new Date("2027-01-01T" + time + ":12Z"), { utc: true, seconds: true }), time + ":12");
  }
  assert.equal(formatRecordedClock("12:05 AM · 1:45 PM · 11:59:12 PM"), "00:05 · 13:45 · 23:59:12");
});
