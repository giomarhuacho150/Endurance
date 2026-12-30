import { createExampleParty } from "./party.ts";
import type { Language } from "../types/pandora";
import type { SplitChestSnapshot } from "../components/SplitChest";

export function createZvZParty(now = Date.now()) {
  return createExampleParty(now - 8 * 60_000, true);
}

// Generate an ordinary Albion log from the same immutable pickups seen in
// Grupo. It passes through the native parser, filters and audit engine.
export function exampleChest(language: Language, party = createZvZParty()): SplitChestSnapshot {
  const es = language === "es";
  const members = party.rows.map(({ member }) => member);
  const first = Math.min(...party.feed.map(item => item.picked_at_ms));
  const last = Math.max(...party.feed.map(item => item.picked_at_ms));
  const lines = [es
    ? "Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad"
    : "Date\tPlayer\tItem\tEnchantment\tQuality\tAmount"];
  const move = (item: typeof party.feed[number], quantity: number, player = item.player_name) => {
    const time = new Date(last + 120_000 + lines.length * 8000).toISOString().slice(0, 19).replace("T", " ");
    lines.push([time, player, es ? item.name_es : item.name_en, item.enchantment, item.quality, quantity].join("\t"));
  };
  for (const item of party.feed) {
    if (item.item_id === "T7_2H_HALBERD@2") continue;
    const short = item.player_name === "Valen" && item.item_id === "T8_RELIC" ? 2 : 0;
    move(item, item.quantity - short);
    if (item.player_name === "Nox") move(item, -1);
    if (item.item_id === "T8_2H_LONGBOW@2") move(item, -1, "Aster");
  }
  return {
    sample: true, activity: "zvz", members, feed: party.feed, raw: lines.join("\n"),
    deaths: [], resolutions: [], guild: members.map(player => player.player_name),
    filter: { period: "session", first, time: new Date(first).toISOString().slice(11, 16) },
  };
}
