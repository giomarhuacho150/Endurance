import test from "node:test";
import assert from "node:assert/strict";
import { materialQuote, quoteSide, sellQuotes } from "../src/lib/marketQuotes.ts";
import { isBlackMarketEligible } from "../src/lib/albionItems.ts";

const now = Date.parse("2027-01-01T00:00Z");
const base = {
  city: "Black Market", sell_price_min: 500, buy_price_max: 400,
  sell_quality: 2, buy_quality: 3,
  sell_price_min_date: "2026-12-31T15:00:00", buy_price_max_date: "2026-12-30T23:59:59Z",
};

test("a recent ask cannot renew yesterday's bid and UTC timestamps expire while open", () => {
  assert.equal(quoteSide(base, true, now).stale, false);
  assert.equal(quoteSide(base, false, now).stale, true);
  assert.equal(quoteSide(base, true, now + 86_400_000).stale, true);
  assert.equal(quoteSide({ ...base, sell_price_min_date: "0001-01-01" }, true, now).stale, true);
});

test("crafts distinguish sell orders from instant sales and use real eligible cities", () => {
  const quotes = [base, { ...base, city: "Thetford", sell_price_min: 0 },
    { ...base, city: "Martlock", sell_price_min: 100, buy_price_max: 0 }];
  const cities = quotes.map(q => q.city);
  assert.equal(isBlackMarketEligible("T8_2H_HALBERD@4"), true);
  assert.equal(isBlackMarketEligible("T8_PLANKS_LEVEL1@1"), false);
  const asks = sellQuotes({ quotes }, cities, true, now);
  const bids = sellQuotes({ quotes }, cities, false, now);
  assert.deepEqual(asks.map(q => [q.city, q.unitPrice, q.quality]), [["Black Market", 500, 2], ["Martlock", 100, 2]]);
  assert.deepEqual(bids.map(q => [q.city, q.quality]), [["Black Market", 3], ["Thetford", 3]]);
  assert.equal(materialQuote({ quotes }, "Thetford", now).city, "Martlock");
  assert.equal(materialQuote({ quotes: [base] }, "Black Market", now), undefined);
});

test("crafting never ranks an outlier as best or applies its fallback to instant sales", () => {
  const quotes = [
    { ...base, city: "Lymhurst", sell_price_min: 19_999_994, craft_sell_reference: 8_150_000 },
    { ...base, city: "Fort Sterling", sell_price_min: 8_199_000 },
    { ...base, city: "Martlock", sell_price_min: 8_100_000 },
  ];
  const cities = quotes.map(q => q.city);
  const asks = sellQuotes({ quotes }, cities, true, now);
  assert.deepEqual(asks.map(q => [q.city, q.unitPrice, q.outlier]), [
    ["Fort Sterling", 8_199_000, false],
    ["Martlock", 8_100_000, false],
    ["Lymhurst", 8_150_000, true],
  ]);
  assert.ok(sellQuotes({ quotes }, cities, false, now).every(q => !q.outlier && q.unitPrice === 400));
});

test("crafting automatic mode (quality 0) preserves resolved quality and rejects 20M outliers", () => {
  const quotes = [
    {
      ...base,
      city: "Lymhurst",
      quality: 2,
      sell_quality: 2,
      sell_price_min: 20_000_000,
      craft_sell_reference: 1_225_000,
    },
    {
      ...base,
      city: "Martlock",
      quality: 2,
      sell_quality: 2,
      sell_price_min: 1_200_000,
    },
    {
      ...base,
      city: "Bridgewatch",
      quality: 3,
      sell_quality: 3,
      sell_price_min: 1_300_000,
    },
  ];
  const cities = quotes.map(q => q.city);
  const asks = sellQuotes({ quality: 0, quotes }, cities, true, now);
  assert.deepEqual(asks.map(q => [q.city, q.unitPrice, q.quality, q.outlier]), [
    ["Bridgewatch", 1_300_000, 3, false],
    ["Martlock", 1_200_000, 2, false],
    ["Lymhurst", 1_225_000, 2, true],
  ]);
});
