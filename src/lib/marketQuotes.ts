import { parseUtcDate } from "./i18n.ts";
import type { CityPriceQuote, ItemMarketComparison } from "../types/endurance";

export const QUOTE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function quoteSide(quote: CityPriceQuote, ask: boolean, now: number) {
  const date = ask ? quote.sell_price_min_date : quote.buy_price_max_date;
  const time = parseUtcDate(date)?.getTime();
  const unitPrice = ask ? quote.sell_price_min : quote.buy_price_max;
  return {
    city: quote.city,
    unitPrice,
    date,
    quality: (ask ? quote.sell_quality : quote.buy_quality) || quote.quality,
    stale: unitPrice > 0 && ((ask ? quote.sell_stale : quote.buy_stale) ||
      time === undefined || time > now + 300_000 || now - time > QUOTE_MAX_AGE_MS),
  };
}

// A bid cannot be used to buy materials. Prefer the selected hub within
// the freshest group, then the least expensive accessible listing.
export function materialQuote(item: ItemMarketComparison | undefined, hub: string, now: number) {
  return item?.quotes
    .filter(q => q.city !== "Black Market" && q.sell_price_min > 0)
    .map(q => quoteSide(q, true, now))
    .sort((a, b) => Number(a.stale) - Number(b.stale) ||
      Number(b.city === hub) - Number(a.city === hub) || a.unitPrice - b.unitPrice)[0];
}

export function sellQuotes(
  item: ItemMarketComparison | undefined,
  cities: readonly string[],
  sellOrder: boolean,
  now: number,
) {
  return (item?.quotes ?? [])
    .filter(q => cities.includes(q.city))
    .map(q => {
      const offer = quoteSide(q, sellOrder, now);
      const reference = sellOrder ? q.craft_sell_reference : undefined;
      return { ...offer, unitPrice: reference ?? offer.unitPrice, outlier: reference !== undefined };
    })
    .filter(q => q.unitPrice > 0)
    .sort((a, b) => Number(a.stale) - Number(b.stale) ||
      Number(a.outlier) - Number(b.outlier) || b.unitPrice - a.unitPrice);
}
