import test from "node:test";
import assert from "node:assert/strict";
import { accumulateChestPage, depositLog, readChestRows } from "../src/lib/chestLog.ts";
import { reconcileChest } from "../src/lib/chestMatch.ts";
import { auditRows, deliveryLabel, reviewPlayers } from "../src/lib/chestReview.ts";
import { reviewPartyChest } from "../src/lib/partyAudit.ts";
import { api } from "../src/lib/tauri.ts";
import { calculateWebSplit } from "../src/lib/webEconomy.ts";
import { splitPot, loadGuildPresets, saveGuildPreset, PRESETS } from "../src/lib/presets.ts";
import { buildSavePayload, pingRecordToCardData, receiptSpec, formatReceiptDiscordText } from "../src/lib/splitReceipt.ts";

test("clipboard accumulates ES/EN pages, preserving same-page multiplicity and rejecting withdrawals", async () => {
    const header = "Fecha;Jugador;Objeto;Cantidad;Acción";
    const row = '04/12/2026 12:00:00;Mara;"Capa, roja";+1.000;Depósito';
    const page = [header, row, row, header, ...["-5", "-1"].map(n => row.replace("+1.000", n)),
        row.replace("Depósito", "Retirada")].join("\r\n");
    const first = accumulateChestPage("", page);
    assert.equal(first.added, 2);
    assert.deepEqual(accumulateChestPage(first.raw, page), { added: 0, raw: first.raw });
    assert.equal(accumulateChestPage(first.raw, "invalid").added, 0);
    const english = ['Player,Item,Date,Amount,Action',
        'Mara,"Capa, roja",12/04/2026 12:00 PM,"1,000",Deposit',
        'Mara,"Capa, roja",12/04/2026 12:01 PM,"1,000",Deposit',
        'Mara,Bag,12/04/2026 12:02 PM,10,Withdrawal'].join("\n");
    const second = accumulateChestPage(first.raw, english);
    assert.equal(second.added, 1);
    assert.equal(accumulateChestPage(second.raw, english).added, 0);
    const result = await api.parseChestLog(second.raw);
    assert.deepEqual(result.entries.map(d => d.amount), [1000, 1000, 1000]);
    assert.equal(result.entries[2].timestamp, "2026-12-04 12:01:00");
    assert.equal(result.total_withdrawals, 0);
    assert.equal(new Set(depositLog(second.raw, true).lines).size, 3);
    assert.equal((await api.parseChestLog(page)).total_deposits, 2000);
});

const item = { player: "Mára", item_name: "Bag", enchantment: 1, quality: 3 };
const pickup = (quantity, at = 0) => ({ ...item, quantity, epoch_secs: at, caller_source: "test" });
const deposit = (amount, at) => ({ ...item, player: " mara ", amount, timestamp: new Date(at * 1000).toISOString(), kind: "deposit" });

test("10 = 6 + 4 within inclusive ±120 seconds, nearest first", () => {
    const result = reconcileChest([pickup(10)], [deposit(6, -120), deposit(4, 90)]);
    assert.deepEqual(result.matches.map(m => [m.pass, m.amount]), [[1, 4], [1, 6]]);
    assert.deepEqual(result.remaining, [0]);
    assert.deepEqual(result.surplus, [0, 0]);
    assert.equal(reconcileChest([pickup(10)], [deposit(10, 90)], 60).matches[0].pass, 2);
});

test("3 + 7 paid from a single late deposit, no double spending across passes", () => {
    const late = reconcileChest([pickup(3), pickup(7)], [deposit(10, 600)]);
    assert.deepEqual(late.matches.map(m => [m.pass, m.amount]), [[2, 3], [2, 7]]);
    assert.deepEqual(late.remaining, [0, 0]);
    const mixed = reconcileChest([pickup(3), pickup(7, 600)], [deposit(9, 600)]);
    assert.deepEqual(mixed.matches.map(m => [m.pass, m.amount]), [[1, 7], [2, 2]]);
    assert.deepEqual(mixed.remaining, [1, 0]);
    assert.deepEqual(reconcileChest([pickup(10)], [deposit(4, 0), deposit(-5, 0),
        { ...deposit(10, 0), kind: "withdrawal" }, { ...deposit(6, 0), quality: 1 }]).remaining, [6]);
});

test("session aliases, tiers, partial 4/10, pending filter, exact completion and surplus", async () => {
    const source = { members: [{ player_name: "Mára", looted_items: [{
        name_es: "Bolsa .1", name_en: "Bag .1", item_id: "T4_BAG@1", quality: 3,
        enchantment: 1, quantity: 10, estimated_unit_value: 10, timestamp_utc: "2026-12-04T12:00:00Z",
    }] }], resolutions: [], deaths: [], guild: [] };
    const raw = "Date\tPlayer\tItem\tQuality\tAmount\n2026-12-04 12:01:00\tmara\tT4.1 Bolsa\tOutstanding\t4";
    const partial = await reviewPartyChest(await api.parseChestLog(raw), source, "es");
    assert.equal(deliveryLabel(partial.items, true), "Parcial 4/10");
    assert.equal(partial.items[0].quantity_missing, 6);
    assert.equal(auditRows(reviewPlayers(partial), true).length, 1);
    const full = raw + "\n2026-12-04 12:02:00\tmara\tT4_BAG@1\t3\t6";
    const complete = await reviewPartyChest(await api.parseChestLog(full), source, "es");
    assert.equal(deliveryLabel(complete.items, true), "Completo 10/10");
    assert.equal(auditRows(reviewPlayers(complete), true).length, 0);
    const extra = await reviewPartyChest(await api.parseChestLog(full + "\n2026-12-04 12:03:00\tmara\tT5.1 Bolsa\t3\t8"), source, "es");
    assert.match(deliveryLabel(extra.items, true), /10\/10.*\+8/);
    assert.equal(readChestRows(raw).entries[0].quality, 3);
});

const costs = [{ label: "Regear", amount: 80 }, { label: "Comida", amount: 20 }];
function split(net, bps, weights) {
    return calculateWebSplit({
        activity: "tracking", valuation: { mode: "manual_closed_price", closed_silver: net },
        expenses: [], repairs_order: "before_tax", guild_tax_bps: bps,
        participants: weights.map((weight, i) => ({
            player_name: "P" + i, role: weight === null ? "excluded" : "member",
            pay_mode: { kind: "weighted_share", weight_bps: weight ?? 10000, minutes_played: 1 },
        })),
    }, "es").result;
}

test("actual sale, fixed costs, custom guild percentage and 100/100/50 weights conserve silver", () => {
    const pot = splitPot(900, 1101, costs);
    assert.equal(pot.netPot, 1001);
    assert.equal(splitPot(900, null, costs).netPot, 800);
    assert.equal(splitPot(900, 0, costs).valid, false);
    assert.equal(splitPot(900, null, [{ amount: -1 }]).valid, false);
    const result = split(pot.netPot, 1250, [10000, 10000, 5000, null]);
    assert.equal(result.total_guild_silver, 125);
    const paid = result.payouts.map(p => p.net_payout_silver);
    assert.deepEqual(paid, [351, 350, 175, 0]);
    assert.equal(paid.reduce((a, b) => a + b) + pot.fixedCosts + result.total_guild_silver, pot.gross);
    assert.deepEqual(split(11, 0, [10000, null, 5000]).payouts.map(p => p.net_payout_silver), [7, 0, 4]);
    const big = split(Number.MAX_SAFE_INTEGER, 0, [10000, 10000, 5000]);
    assert.equal(big.total_players_payout_silver, Number.MAX_SAFE_INTEGER);
});

test("local presets can be updated and deleted independently of activity defaults", t => {
    const store = new Map();
    const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    t.after(() => { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else delete globalThis.localStorage; });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
        getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
    } });
    saveGuildPreset([], "Raid", 1250);
    saveGuildPreset(loadGuildPresets(), "Raid", 375);
    assert.deepEqual(loadGuildPresets(), [{ name: "Raid", bps: 375 }]);
    saveGuildPreset(loadGuildPresets(), "Raid", null);
    assert.deepEqual(loadGuildPresets(), []);
    assert.equal(PRESETS.zvz.reserveBps, 10000);
});

test("history preserves gross, expenses, rate, exclusion and weights for Discord and PNG", () => {
    const data = { activity: "tracking", title: "Raid", gross: 1101, edited: true, costs, fixedCosts: 100,
        guildBps: 1250, guildTax: 125, repair: 0, distributable: 876, players: 2, missingPlayers: [],
        participants: [{ name: "A", role: "member", finalPayout: 584 }, { name: "B", role: "member", weightBps: 5000, finalPayout: 292 },
            { name: "C", role: "excluded", finalPayout: 0 }] };
    const loaded = pingRecordToCardData(buildSavePayload("id", data, ""));
    const discord = formatReceiptDiscordText(loaded, "en");
    for (const word of ["actual sale", "Regear", "Comida", "12.5%", "50%", "Excluded", "292"]) assert.ok(discord.includes(word), word);
    const spec = receiptSpec(loaded, "en");
    assert.deepEqual(spec.payouts.map(p => p.amount), [584, 292, 0]);
    assert.equal(spec.payouts[1].badge, "50%");
    assert.equal(spec.payouts[2].badge, "Excluded");
    assert.ok(spec.summary.some(e => e.label.includes("12.5%") && e.amount === -125));
    assert.ok(spec.summary.some(e => e.label.includes("actual sale") && e.amount === 1101));
});

test("late consolidated deposit reaches the web report as 10/10 and clears pending rows", async () => {
    const raw = 'Fecha;Hora;Jugador;Objeto;Cantidad\n04/12/2026;12:18:00;Mara;T4.1 Runa;10';
    const source = {
        members: [{ player_name: "Mara", looted_items: [3, 7].map(quantity => ({
            name_es: "Runa del iniciado", name_en: "Adept's Rune", item_id: "T4_RUNE@1",
            quality: 1, enchantment: 1, quantity, timestamp_utc: "2026-12-04 12:00:00", estimated_unit_value: 5,
        })) }],
        resolutions: [], deaths: [], guild: [],
    };
    const report = await reviewPartyChest(await api.parseChestLog(raw), source, "en");
    assert.deepEqual(report.matched, { temporal: 0, residual: 10 });
    assert.equal(deliveryLabel(report.items, true), "Completo 10/10");
    assert.deepEqual(auditRows(reviewPlayers(report), true), []);
});

test("quoted fields and fractional timestamps survive clipboard normalization", () => {
    const line = '2026-01-01T10:00:01.100Z,Mara,"Bag ""A"", blue",1,234';
    const page = accumulateChestPage("", "Date,Player,Item,Quantity\n" + line);
    const next = accumulateChestPage(page.raw, "Date,Player,Item,Quantity\n" + line.replace(".100", ".200"));
    assert.equal(next.added, 1);
    const parsed = readChestRows(next.raw);
    assert.deepEqual(parsed.entries.map(row => row.amount), [1234, 1234]);
    assert.equal(parsed.entries[0].item_name, 'Bag "A", blue');
});
