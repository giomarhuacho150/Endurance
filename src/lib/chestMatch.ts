import type { ChestLogEntry, ExternalLootEvent } from "../types/endurance";
import { auditKey } from "./chestReview.ts";
import { chestItem, chestTime } from "./chestLog.ts";

type Item = Pick<ChestLogEntry, "player" | "item_name" | "enchantment">;

function identity(row: Item) {
    const item = chestItem(row.item_name, row.enchantment);
    return JSON.stringify([auditKey(row.player), auditKey(item.item_name), item.enchantment]);
}

export function reconcileChest(pickups: ExternalLootEvent[], entries: ChestLogEntry[], seconds = 120) {
    const tolerance = Number.isFinite(seconds) ? Math.min(120, Math.max(60, seconds)) : 120;
    const deposits = entries.filter(d => d.kind !== "withdrawal" && d.amount > 0);
    const remaining = pickups.map(p => Math.max(0, p.quantity));
    const surplus = deposits.map(d => d.amount);
    const times = pickups.map(p => p.epoch_secs ?? (chestTime(p.timestamp) ?? NaN) / 1000);
    const groups = new Map<string, { grades: Set<number>; byMinute: Map<number, number[]> }>();
    for (const [i, pickup] of pickups.entries()) {
        const key = identity(pickup);
        const group = groups.get(key) ?? { grades: new Set<number>(), byMinute: new Map<number, number[]>() };
        group.grades.add(pickup.quality || 0);
        const minute = Math.floor(times[i] / 60);
        const ids = group.byMinute.get(minute) ?? [];
        ids.push(i);
        group.byMinute.set(minute, ids);
        groups.set(key, group);
    }
    const byItem = new Map<string, number[]>();
    const candidates: { i: number; j: number; distance: number }[] = [];
    for (const [j, deposit] of deposits.entries()) {
        const key = identity(deposit);
        const group = groups.get(key);
        if (!group) continue;
        const { grades, byMinute } = group;
        // Unknown quality is safe only when there is one possible grade.
        const quality = grades.size === 1 && (!deposit.quality || grades.has(0))
            ? [...grades][0] : deposit.quality || 0;
        const bucket = key + "#" + quality;
        const indices = byItem.get(bucket) ?? [];
        indices.push(j);
        byItem.set(bucket, indices);
        const time = (chestTime(deposit.timestamp) ?? NaN) / 1000;
        for (let minute = Math.floor((time - tolerance) / 60); minute <= (time + tolerance) / 60; minute++) {
            for (const i of byMinute.get(minute) ?? []) {
                if ((pickups[i].quality || 0) !== quality) continue;
                const distance = Math.abs(times[i] - time);
                if (distance <= tolerance) candidates.push({ i, j, distance });
            }
        }
    }
    const matches: { pickup: number; deposit: number; amount: number; pass: 1 | 2 }[] = [];
    function consume(i: number, j: number, pass: 1 | 2) {
        const amount = Math.min(remaining[i], surplus[j]);
        if (!amount) return;
        remaining[i] -= amount;
        surplus[j] -= amount;
        matches.push({ pickup: i, deposit: j, amount, pass });
    }
    candidates.sort((a, b) => a.distance - b.distance || a.i - b.i || a.j - b.j);
    for (const { i, j } of candidates) consume(i, j, 1);
    // FIFO within each grade. Both passes spend the same balances.
    const cursor = new Map<string, number>();
    for (const [i, pickup] of pickups.entries()) {
        if (!remaining[i]) continue;
        const key = identity(pickup) + "#" + (pickup.quality || 0);
        const ids = byItem.get(key) ?? [];
        let k = cursor.get(key) ?? 0;
        while (remaining[i] && k < ids.length) {
            consume(i, ids[k], 2);
            if (!surplus[ids[k]]) k++;
        }
        cursor.set(key, k);
    }
    const allocated: ChestLogEntry[] = matches.map(({ pickup, deposit, amount }) => ({
        ...deposits[deposit], amount, player: pickups[pickup].player,
        item_name: pickups[pickup].item_name, enchantment: pickups[pickup].enchantment,
        quality: pickups[pickup].quality ?? 0,
    }));
    for (const [j, amount] of surplus.entries()) {
        if (amount) allocated.push({ ...deposits[j], amount });
    }
    const matched = { temporal: 0, residual: 0 };
    for (const m of matches) matched[m.pass === 1 ? "temporal" : "residual"] += m.amount;
    return { matches, remaining, surplus, allocated, matched };
}
