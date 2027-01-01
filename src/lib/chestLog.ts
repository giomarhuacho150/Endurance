import type { ChestLogEntry, Language } from "../types/endurance";
import { appendChestPage, auditKey } from "./chestReview.ts";

export function cells(line: string, delimiter: string): string[] {
    const fields: string[] = [];
    let value = "";
    let quoted = false;
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '"') {
            if (quoted && line[index + 1] === '"') {
                value += '"';
                index++;
            } else quoted = !quoted;
        } else if (char === delimiter && !quoted) {
            fields.push(value.trim());
            value = "";
        } else value += char;
    }
    fields.push(value.trim());
    return fields;
}

export function delimiterFor(lines: string[]): string {
    const candidates = ["\t", ";", ","];
    return (
        candidates
            .map(delimiter => ({
                delimiter,
                count: lines.slice(0, 5).reduce((sum, line) => sum + cells(line, delimiter).length - 1, 0),
            }))
            .sort((a, b) => b.count - a.count)[0]?.delimiter ?? "\t"
    );
}

export function headerKey(value: string): string {
    return auditKey(value)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9_ ]/g, "")
        .trim();
}

const aliases: Record<string, string> = {
    date: "timestamp",
    timestamp: "timestamp",
    time: "timestamp",
    datetime: "timestamp",
    fecha: "timestamp",
    hora: "timestamp",
    "fecha y hora": "timestamp",
    player: "player",
    member: "player",
    character: "player",
    user: "player",
    jugador: "player",
    miembro: "player",
    personaje: "player",
    usuario: "player",
    item: "item",
    "item name": "item",
    object: "item",
    objeto: "item",
    articulo: "item",
    "nombre del objeto": "item",
    enchantment: "enchantment",
    enchant: "enchantment",
    tier: "tier",
    nivel: "tier",
    movement: "action",
    movimiento: "action",
    "player name": "player",
    "nombre del jugador": "player",
    "date time": "timestamp",
    "fecha hora": "timestamp",
    date_utc: "timestamp",
    timestamp_utc: "timestamp",
    "fecha utc": "timestamp",
    "date utc": "timestamp",
    "item id": "item",
    item_name: "item",
    player_name: "player",
    encantamiento: "enchantment",
    encanto: "enchantment",
    quality: "quality",
    calidad: "quality",
    amount: "amount",
    quantity: "amount",
    qty: "amount",
    count: "amount",
    cantidad: "amount",
    monto: "amount",
    unidades: "amount",
    action: "action",
    type: "action",
    accion: "action",
    tipo: "action",
};

export function chestTime(value: string, language: Language | null = null): number | null {
    const clean = value.trim().replace(/\s*(UTC|GMT)$/i, "").replace(/([ap])\.\s*m\./i, "$1M");
    const local = clean.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i);
    if (local) {
        const [, a, b, year, hour = "0", minute = "00", second = "00", period] = local;
        const us = +b > 12 || (+a <= 12 && clean.includes("/") && language === "en");
        const month = +(us ? a : b), day = +(us ? b : a);
        if (period && (+hour < 1 || +hour > 12)) return null;
        const h = period ? +hour % 12 + (period.toUpperCase() === "PM" ? 12 : 0) : +hour;
        const date = new Date(Date.UTC(+year, month - 1, day, h, +minute, +second));
        return date.getUTCMonth() === month - 1 && date.getUTCDate() === day && h < 24 && +minute < 60 && +second < 60
            ? date.getTime() : null;
    }
    const iso = clean.replace(/^(\d{4})[./](\d{2})[./](\d{2})/, "$1-$2-$3").replace(" ", "T");
    if (!/^\d{4}-\d\d-\d\d(?:T|$)/.test(iso)) return null;
    const day = new Date(iso.slice(0, 10) + "T00:00:00Z");
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== iso.slice(0, 10)) return null;
    const ms = Date.parse(iso.length === 10 || /(?:Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : iso + "Z");
    return Number.isFinite(ms) ? ms : null;
}

export function chestItem(name: string, enchantment: number) {
    const level = enchantment || Number(name.match(/\bT[1-8]\.([1-4])\b|[.@]([1-4])$/i)?.[0].slice(-1) ?? 0);
    const base = name.replace(/\b(T[1-8])\.[0-4]\b/i, "$1").replace(/\s*[.@][1-4]$/, "").trim();
    return { item_name: base, enchantment: level };
}

const grades = new Map([
    ["normal", 1], ["good", 2], ["buena", 2], ["bueno", 2], ["outstanding", 3],
    ["sobresaliente", 3], ["excellent", 4], ["excelente", 4], ["masterpiece", 5], ["obra maestra", 5],
]);

export function readChestRows(raw: string) {
    const entries: ChestLogEntry[] = [];
    const warnings: string[] = [];
    let language: Language | null = null;
    let columns: string[] = [];
    let delimiter = "";
    for (const [index, rawLine] of raw.split(/\r?\n/).entries()) {
        const line = rawLine.trim();
        if (!line) continue;
        const separator = delimiterFor([line]);
        const row = cells(line, separator);
        const header = row.map(v => aliases[headerKey(v)] ?? "");
        if (header.includes("player") && header.includes("item") && header.includes("amount")) {
            language = row.some(v => /^(fecha|jugador|objeto|cantidad|miembro|personaje|usuario|articulo|monto|unidades)/.test(headerKey(v))) ? "es" : "en";
            columns = header;
            delimiter = separator;
            continue;
        }
        const keys = columns.length && separator === delimiter ? columns : row.length >= 6
            ? ["timestamp", "player", "item", "enchantment", "quality", "amount", "action"]
            : ["timestamp", "player", "item", "amount", "action"];
        // An unquoted comma may be a thousands separator in an otherwise valid CSV.
        if (separator === "," && row.length > keys.length && keys === columns) {
            const start = keys.indexOf("amount");
            const count = row.length - keys.length + 1;
            const parts = row.slice(start, start + count);
            if (parts.slice(1).every(part => /^\d{3}$/.test(part))) row.splice(start, count, parts.join(","));
            else {
                warnings.push(`Línea ${index + 1} inválida`);
                continue;
            }
        }
        const get = (key: string) => row[keys.indexOf(key)] ?? "";
        const player = get("player");
        const tier = get("tier").match(/^T?([1-8])(?:\.([0-4]))?$/i);
        let item = get("item");
        if (tier && item && !/\bT[1-8](?:\b|_)/i.test(item)) item = "T" + tier[1] + " " + item;
        const explicit = get("enchantment").replace(/^[@.]/, "");
        const normalized = chestItem(item, Number(explicit || tier?.[2] || 0));
        const { enchantment } = normalized;
        const quality = grades.get(headerKey(get("quality"))) ?? Number(get("quality"));
        const rawAmount = get("amount").replace(/−/g, "-");
        const amount = /^[+-]?(?:\d+|\d{1,3}(?:[.,'\s]\d{3})+)$/.test(rawAmount)
            ? Number(rawAmount.replace(/[.,'\s]/g, "")) : NaN;
        const date = keys.map((key, i) => key === "timestamp" ? row[i] : "").filter(Boolean).join(" ");
        const ms = chestTime(date, language);
        if (!player || !item || !Number.isSafeInteger(amount) || !Number.isInteger(enchantment) ||
            enchantment < 0 || enchantment > 4 || (ms === null && date !== "") || !/^[0-4]?$/.test(explicit)) {
            warnings.push(`Línea ${index + 1} inválida`);
            continue;
        }
        if (!amount) continue;
        const withdrawal = amount < 0 || keys.some((key, i) =>
            key === "action" && /retir|withdr|took|removed|^out$|extracci/i.test(row[i] ?? ""));

        entries.push({
            timestamp: ms === null ? "" : new Date(ms).toISOString().replace(/(?:\.000)?Z$/, "").replace("T", " "),
            player, item_name: normalized.item_name,
            enchantment, quality: Number.isInteger(quality) && quality >= 0 && quality <= 5 ? quality : 0,
            amount: withdrawal ? -Math.abs(amount) : amount, kind: withdrawal ? "withdrawal" : "deposit",
            raw_line: index + 1, clearing_sweep: false,
        });
    }
    return { entries, language, warnings };
}

function depositLine(row: ChestLogEntry) {
    return [row.timestamp, row.player, row.item_name, row.enchantment, row.quality, row.amount]
        .map(cell => '"' + String(cell).replaceAll('"', '""') + '"').join("\t");
}

// The native window detector deduplicates raw lines. A source ordinal preserves
// the multiplicity already established at the clipboard boundary.
export function depositLog(raw: string, native = false) {
    const { entries, language, warnings } = readChestRows(raw);
    const lines = entries.filter(row => row.amount > 0).map(row =>
        depositLine(row) + (native ? "\t" + row.raw_line : ""));
    const header = language === "es" ? "Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad" :
        "Date\tPlayer\tItem\tEnchantment\tQuality\tAmount";
    return { header, lines, warnings, raw: lines.length ? [header, ...lines].join("\n") : "" };
}

export function accumulateChestPage(previous: string, page: string) {
    const before = depositLog(previous);
    const incoming = depositLog(page);
    const combined = appendChestPage(before.lines.join("\n"), incoming.lines.join("\n"));
    const added = combined ? combined.split("\n").length - before.lines.length : 0;
    return { added, raw: added ? (before.lines.length ? before.header : incoming.header) + "\n" + combined : previous };
}
