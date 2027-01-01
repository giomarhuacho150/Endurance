import { QUOTE_MAX_AGE_MS, quoteSide } from "./marketQuotes.ts";
import { parseUtcDate } from "./i18n.ts";
import type { AlbionServer, MarketQueryResponse } from "../types/endurance";

export const MARKET_CITIES = [
  "Caerleon", "Bridgewatch", "Fort Sterling", "Lymhurst", "Martlock", "Thetford", "Brecilien", "Black Market",
];
export const DEFAULT_PRICE_TTL_MS = 900_000;
export const marketItemId = (id: string) => id.trim().toUpperCase();
export const marketCity = (city: string) => city.trim().replace(/\s+/g, " ").toLowerCase();
export const marketKey = (server: string, id: string, quality: number, city: string) =>
  JSON.stringify([server.trim().toLowerCase(), marketItemId(id), quality, marketCity(city)]);

export function createPriceCache<T>(now = Date.now) {
  const values = new Map<string, { value: T; at: number }>();
  const pending = new Map<string, Promise<T>>();
  return {
    clear() {
      values.clear();
      pending.clear();
    },
    get(key: string, load: () => Promise<T>, ttl: number, force = false, usable = (_value: T) => true, merge = (_previous: T, value: T) => value) {
      const current = pending.get(key);
      if (current) return current;
      const previous = values.get(key);
      if (!force && previous && now() - previous.at < ttl) return Promise.resolve(previous.value);
      const request = Promise.resolve().then(load).then(value => {
        if (!usable(value)) return previous?.value ?? value;
        if (previous) value = merge(previous.value, value);
        if (pending.get(key) === request) {
          values.delete(key);
          values.set(key, { value, at: now() });
          if (values.size > 4096) values.delete(values.keys().next().value!);
        }
        return value;
      }).catch(error => {
        if (previous) return previous.value;
        throw error;
      }).finally(() => {
        if (pending.get(key) === request) pending.delete(key);
      });
      pending.set(key, request);
      return request;
    },
  };
}

type Side = { price: number; time: number };
type CitySides = { ask?: Side; bid?: Side };
export type LootPriceBook = ReadonlyMap<string, ReadonlyMap<string, CitySides>>;

const listeners = new Set<() => void>();
let book: LootPriceBook = new Map();
export const readLootPrices = () => book;
export function subscribeLootPrices(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishLootPrices(response: MarketQueryResponse, now = Date.now()) {
  const next = new Map(book);
  let changed = false;
  for (const item of response.items) {
    for (const quote of item.quotes) {
      for (const ask of [true, false]) {
        const side = quoteSide(quote, ask, now);
        const time = parseUtcDate(side.date)?.getTime();
        if (!(side.unitPrice > 0) || side.stale || time === undefined) continue;
        const key = marketKey(response.server, item.item_id, side.quality || item.quality, "");
        const city = marketCity(quote.city);
        const cities = next.get(key);
        const previous = cities?.get(city);
        const field = ask ? "ask" : "bid";
        const old = previous?.[field];
        if (old && (old.time > time || (old.time === time && old.price === side.unitPrice))) continue;
        next.delete(key);
        next.set(key, new Map(cities).set(city, { ...previous, [field]: { time, price: side.unitPrice } }));
        changed = true;
      }
    }
  }
  if (!changed) return;
  while (next.size > 4096) next.delete(next.keys().next().value!);
  book = next;
  listeners.forEach(listener => listener());
}

export function cachedLootPrice(prices: LootPriceBook, server: AlbionServer, id: string, quality: number, now: number) {
  const cities = prices.get(marketKey(server, id, quality, ""));
  if (!cities) return undefined;
  for (const royal of [true, false]) {
    for (const side of ["ask", "bid"] as const) {
      const values = [...cities].filter(([city]) => !royal || city !== "black market")
        .flatMap(([, value]) => {
          const quote = value[side];
          return quote && quote.time <= now + 300_000 && now - quote.time <= QUOTE_MAX_AGE_MS
            ? [quote.price] : [];
        })
        .sort((a, b) => a - b);
      const middle = Math.floor(values.length / 2);
      if (values.length) return Math.floor((values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2);
    }
  }
}

export type MarketRequest = {
  server: AlbionServer;
  item_ids: string[];
  locations: string[];
  quality: number;
  force_refresh?: boolean;
  cache_only?: boolean;
};

export function normalizeMarketRequest(payload: MarketRequest) {
  const item_ids = [...new Set(payload.item_ids.map(marketItemId).filter(Boolean))];
  const locations = [...new Map(payload.locations.filter(city => city.trim()).map(city => {
    const key = marketCity(city);
    return [key, MARKET_CITIES.find(known => marketCity(known) === key) ?? city.trim()];
  })).values()];
  return { ...payload, item_ids, locations };
}

export function marketRequestKey(payload: MarketRequest) {
  return JSON.stringify(payload.item_ids.flatMap(id =>
    (payload.locations.length ? payload.locations : MARKET_CITIES)
      .map(city => marketKey(payload.server, id, payload.quality, city))).sort());
}
