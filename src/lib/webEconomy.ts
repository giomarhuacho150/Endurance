import type {
    AuditInput,
    AuditReport,
    ChestLogEntry,
    ChestParseResult,
    Language,
    SplitComputationResponse,
    SplitInput,
    SplitResult,
} from "../types/endurance";
import { auditKey } from "./chestReview.ts";
import { formatSilver } from "./i18n.ts";

function cells(line: string, delimiter: string): string[] {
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

function delimiterFor(lines: string[]): string {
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

function headerKey(value: string): string {
    return auditKey(value)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9_ ]/g, "")
        .trim();
}

function parseDate(value: string): number | null {
    const clean = value
        .trim()
        .replace(/\s+UTC$/i, "Z")
        .replace(/\s+GMT$/i, "Z");
    const direct = Date.parse(clean);
    if (Number.isFinite(direct)) return direct;
    const slash = clean.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!slash) return null;
    let [, day, month, year, hour, minute, second = "0", meridiem = ""] = slash;
    let h = Number(hour);
    if (meridiem.toUpperCase() === "PM" && h < 12) h += 12;
    if (meridiem.toUpperCase() === "AM" && h === 12) h = 0;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), h, Number(minute), Number(second)));
    return Number.isFinite(date.getTime()) ? date.getTime() : null;
}

function normalizedStamp(value: string): string {
    const epoch = parseDate(value);
    return epoch === null ? value.trim() : new Date(epoch).toISOString().slice(0, 19).replace("T", " ");
}

function parseNumber(value: string): number | null {
    const clean = value.trim().replace(/[\s,']/g, "");
    if (!/^-?\d+$/.test(clean)) return null;
    const amount = Number(clean);
    return Number.isSafeInteger(amount) ? amount : null;
}

function enchantmentFrom(item: string, explicit: string): number {
    const value = explicit.trim().replace(/^\./, "").replace(/^@/, "");
    const parsed = Number(value);
    const suffix = item.match(/(?:@|\s+\.)([1-4])$/i)?.[1];
    return Math.min(4, Math.max(0, Number.isInteger(parsed) && parsed > 0 ? parsed : Number(suffix ?? 0)));
}

export function parseWebChestLog(raw: string, timeFilter: any = null): ChestParseResult {
    const lines = raw
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    if (!lines.length)
        return {
            entries: [],
            detected_language: null,
            total_deposits: 0,
            total_withdrawals: 0,
            warnings: [],
            time_filter: null,
            detected_windows: [],
            recommended_window_id: null,
        };
    const delimiter = delimiterFor(lines);
    const first = cells(lines[0], delimiter);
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
        tier: "enchantment",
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
    const columns = first.map(value => aliases[headerKey(value)] ?? "");
    const hasHeader = columns.includes("player") && columns.includes("item") && columns.includes("amount");
    const index = (name: string) => columns.indexOf(name);
    const language =
        hasHeader &&
        columns.includes("timestamp") &&
        first.some(value => ["fecha", "jugador", "objeto", "cantidad"].includes(headerKey(value)))
            ? "es"
            : "en";
    const warnings: string[] = [];
    const entries: ChestLogEntry[] = [];
    const seen = new Set<string>();
    let totalDeposits = 0;
    let totalWithdrawals = 0;
    const start = hasHeader ? 1 : 0;
    for (let lineIndex = start; lineIndex < lines.length; lineIndex++) {
        const row = cells(lines[lineIndex], delimiter);
        let timestamp: string,
            player: string,
            item: string,
            ench: number,
            quality: number,
            amountRaw: string,
            action = "";
        if (hasHeader) {
            timestamp = row[index("timestamp")] ?? "";
            player = row[index("player")] ?? "";
            item = row[index("item")] ?? "";
            ench = enchantmentFrom(item, row[index("enchantment")] ?? "");
            quality = Math.min(5, Math.max(0, parseNumber(row[index("quality")] ?? "") ?? 0));
            amountRaw = row[index("amount")] ?? "";
            action = row[index("action")] ?? "";
        } else if (row.length >= 6) {
            [timestamp, player, item] = row;
            ench = enchantmentFrom(item, row[3] ?? "");
            quality = Math.min(5, Math.max(0, parseNumber(row[4] ?? "") ?? 0));
            amountRaw = row[5] ?? "";
            action = row[6] ?? "";
        } else if (row.length >= 4) {
            [timestamp, player, item, amountRaw] = row;
            ench = enchantmentFrom(item, "");
            quality = 0;
        } else {
            warnings.push(`Línea ${lineIndex + 1}: columnas insuficientes.`);
            continue;
        }
        if (!player?.trim() || !item?.trim()) {
            warnings.push(`Línea ${lineIndex + 1}: falta jugador u objeto.`);
            continue;
        }
        let amount = parseNumber(amountRaw ?? "");
        if (amount === null) {
            warnings.push(`Línea ${lineIndex + 1}: cantidad inválida.`);
            continue;
        }
        if (/(retir|withdraw|took|^out$)/i.test(action) && amount > 0) amount = -amount;
        if (!amount) continue;
        const unique = lines[lineIndex];
        if (seen.has(unique)) continue;
        seen.add(unique);
        const normalizedTime = normalizedStamp(timestamp ?? "");
        entries.push({
            timestamp: normalizedTime,
            player: player.trim(),
            item_name: item.trim().replace(/\s+\.[1-4]$/, ""),
            enchantment: ench,
            quality,
            amount,
            kind: amount > 0 ? "deposit" : "withdrawal",
            raw_line: lineIndex + 1,
            clearing_sweep: false,
        });
        if (amount > 0) totalDeposits += amount;
        else totalWithdrawals += Math.abs(amount);
    }
    const dated = entries
        .map(entry => parseDate(entry.timestamp))
        .filter((value): value is number => value !== null)
        .sort((a, b) => a - b);
    const latest = dated[dated.length - 1] ?? null;
    let startMs: number | null = null;
    let endMs: number | null = null;
    if (timeFilter?.mode === "range_utc") {
        startMs = timeFilter.start ? parseDate(String(timeFilter.start)) : null;
        endMs = timeFilter.end ? parseDate(String(timeFilter.end)) : null;
    } else if (timeFilter?.mode === "since_utc") {
        startMs = parseDate(String(timeFilter.time));
    } else if (timeFilter?.mode === "last_hours" && latest !== null) {
        startMs = latest - Math.max(0, Number(timeFilter.hours) || 0) * 3_600_000;
        endMs = latest;
    }
    const filtered =
        timeFilter?.mode && timeFilter.mode !== "all"
            ? entries.filter(entry => {
                  const epoch = parseDate(entry.timestamp);
                  if (epoch === null) return true;
                  return (startMs === null || epoch >= startMs) && (endMs === null || epoch <= endMs);
              })
            : entries;
    const filteredDeposits = filtered.reduce((sum, entry) => sum + Math.max(0, entry.amount), 0);
    const filteredWithdrawals = filtered.reduce((sum, entry) => sum + Math.max(0, -entry.amount), 0);
    const detectedWindow = dated.length
        ? {
              id: "web-window-1",
              kind: totalWithdrawals > totalDeposits ? ("withdrawal_only" as const) : ("deposit_burst" as const),
              start_utc: new Date(dated[0]).toISOString(),
              end_utc: new Date(dated[dated.length - 1]!).toISOString(),
              entry_count: entries.length,
              player_count: new Set(entries.map(entry => auditKey(entry.player))).size,
              depositor_count: new Set(entries.filter(entry => entry.amount > 0).map(entry => auditKey(entry.player)))
                  .size,
              total_deposits: totalDeposits,
              total_withdrawals: totalWithdrawals,
              primary_player: null,
          }
        : null;
    return {
        entries: filtered,
        detected_language: hasHeader ? language : null,
        total_deposits: filteredDeposits,
        total_withdrawals: filteredWithdrawals,
        warnings,
        time_filter: {
            total_entries: entries.length,
            kept_entries: filtered.length,
            discarded_entries: entries.length - filtered.length,
            undated_entries: entries.filter(entry => parseDate(entry.timestamp) === null).length,
            window_start_utc: startMs === null ? null : new Date(startMs).toISOString(),
            window_end_utc: endMs === null ? undefined : new Date(endMs).toISOString(),
            latest_entry_utc: latest === null ? null : new Date(latest).toISOString(),
        },
        detected_windows: detectedWindow ? [detectedWindow] : [],
        recommended_window_id: detectedWindow?.id ?? null,
    };
}

function cents(pool: number, bps: number): number {
    return Math.floor((pool * bps) / 10_000);
}

function allocate(pool: number, units: number[]): { shares: number[]; remainder: number } {
    const total = units.reduce((sum, unit) => sum + unit, 0);
    const shares = units.map(unit => (total > 0 ? Math.floor((pool * unit) / total) : 0));
    const remainder = pool - shares.reduce((sum, share) => sum + share, 0);
    const fractions = units
        .map((unit, index) => ({ index, fraction: total > 0 ? (pool * unit) % total : 0 }))
        .filter(item => item.fraction > 0)
        .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (const { index } of fractions.slice(0, remainder)) shares[index]++;
    return { shares, remainder };
}

function bonusPool(bonus: any, count: number, pool: number): number {
    if (!count || !bonus || bonus.kind === "none") return 0;
    if (bonus.kind === "percent") {
        if (bonus.bps > 10_000 || bonus.bps < 0) throw new Error("Porcentaje de bonificación inválido.");
        return cents(pool, bonus.bps);
    }
    if (bonus.kind === "fixed") {
        if (bonus.amount_silver < 0) throw new Error("Pago fijo negativo no permitido.");
        return bonus.amount_silver * count;
    }
    return 0;
}

function csvField(value: unknown): string {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function calculateWebSplit(input: SplitInput, language: Language): SplitComputationResponse {
    const participants = input.participants ?? [];
    const guildTaxBps = input.guild_tax_bps ?? 0;
    if (guildTaxBps < 0 || guildTaxBps > 10_000) throw new Error("Porcentaje de impuesto inválido.");
    if (!participants.some(player => player.role !== "excluded") && guildTaxBps !== 10_000)
        throw new Error("No hay participantes para calcular el split.");
    let raw = 0;
    let tabDiscountBps = 0;
    let discount = 0;
    let effective = 0;
    if (input.valuation.mode === "tab_discount") {
        raw = input.valuation.estimated_tab_silver;
        tabDiscountBps = input.valuation.discount_bps;
        if (raw < 0 || tabDiscountBps < 0 || tabDiscountBps > 10_000)
            throw new Error("Valor estimado o descuento inválido.");
        effective = Math.floor((raw * (10_000 - tabDiscountBps)) / 10_000);
        discount = raw - effective;
    } else {
        raw = input.valuation.closed_silver;
        if (raw < 0) throw new Error("El precio cerrado no puede ser negativo.");
        effective = raw;
    }
    const requestedExpenses = (input.expenses ?? []).reduce((sum, expense) => {
        if (expense.amount_silver < 0) throw new Error("No se permiten gastos negativos.");
        return sum + expense.amount_silver;
    }, 0);
    const taxBase = input.repairs_order === "before_tax" ? Math.max(0, effective - requestedExpenses) : effective;
    const guildTax = cents(taxBase, guildTaxBps);
    const expenses = Math.min(requestedExpenses, Math.max(0, effective - guildTax));
    const uncoveredExpenses = requestedExpenses - expenses;
    const available = effective - guildTax - expenses;
    const shareUnits = participants.map(player => {
        if (player.role === "excluded" || player.pay_mode.kind === "fixed_pay" || player.role === "scout") return 0;
        return Math.max(0, player.pay_mode.weight_bps) * Math.max(0, player.pay_mode.minutes_played);
    });
    const fixedPay = participants.reduce((sum, player) => {
        if (player.role === "excluded" || player.pay_mode.kind !== "fixed_pay") return sum;
        if (player.pay_mode.amount_silver < 0) throw new Error("Pago fijo negativo no permitido.");
        return sum + player.pay_mode.amount_silver;
    }, 0);
    const callerCount = participants.filter(player => player.role === "caller").length;
    const scouts = participants.filter(player => player.role === "scout").length;
    const callerBonus = bonusPool(input.caller_bonus, callerCount, available);
    const scoutBonus = bonusPool(input.scout_bonus, scouts, available);
    const reserved = fixedPay + callerBonus + scoutBonus;
    if (reserved > available) throw new Error("El bote no alcanza para cubrir los pagos fijos y bonificaciones.");
    const weightedPool = available - reserved;
    if (weightedPool > 0 && shareUnits.every(unit => unit === 0))
        throw new Error("No hay participantes ponderados con minutos y peso.");
    const weighted = allocate(weightedPool, shareUnits);
    const callerShares = allocate(
        callerBonus,
        participants.map(player => Number(player.role === "caller")),
    );
    const scoutShares = allocate(
        scoutBonus,
        participants.map(player => Number(player.role === "scout")),
    );
    const weightedCount = shareUnits.filter(unit => unit > 0).length;
    const basePerPerson = Math.floor(weightedPool / Math.max(1, weightedCount));
    const warnings: string[] = [];
    if (uncoveredExpenses > 0) warnings.push(`Gastos sin cubrir: ${uncoveredExpenses} de plata.`);
    let finesCollected = 0;
    const payouts = participants.map((player, index) => {
        const included = player.role !== "excluded";
        const basePayout = !included
            ? 0
            : player.pay_mode.kind === "fixed_pay"
              ? player.pay_mode.amount_silver
              : weighted.shares[index];
        const roleBonus = callerShares.shares[index] + scoutShares.shares[index];
        const beforeFines = basePayout + roleBonus;
        const fineRequested = (player.fines ?? []).reduce((sum, fine) => {
            if (fine.percent_bps && (fine.percent_bps < 0 || fine.percent_bps > 10_000))
                throw new Error("Porcentaje de multa inválido.");
            if (fine.amount_silver < 0) throw new Error("Multa negativa no permitida.");
            return sum + fine.amount_silver + cents(beforeFines, fine.percent_bps ?? 0);
        }, 0);
        const applied = included ? Math.min(fineRequested, beforeFines) : 0;
        const debt = included ? fineRequested - applied : 0;
        if (debt > 0) warnings.push(`${player.player_name} tiene una deuda de ${debt} de plata.`);
        finesCollected += applied;
        const reasons = (player.fines ?? [])
            .filter(fine => included && (fine.amount_silver > 0 || (fine.percent_bps ?? 0) > 0))
            .map(fine =>
                fine.percent_bps
                    ? `${fine.reason.trim()} (${fine.percent_bps / 100}%)`
                    : fine.reason.trim()
                      ? `${fine.reason.trim()} (${fine.amount_silver})`
                      : String(fine.amount_silver),
            );
        return {
            player_name: player.player_name,
            role: player.role,
            is_fixed_pay: player.pay_mode.kind === "fixed_pay",
            weight_bps: player.pay_mode.kind === "weighted_share" ? player.pay_mode.weight_bps : 0,
            minutes_played: player.pay_mode.kind === "weighted_share" ? player.pay_mode.minutes_played : 0,
            share_ratio_bps: shareUnits.reduce((sum, value) => sum + value, 0)
                ? Math.floor((shareUnits[index] * 10_000) / shareUnits.reduce((sum, value) => sum + value, 0))
                : 0,
            base_payout_silver: basePayout,
            role_bonus_silver: roleBonus,
            fine_bonus_silver: 0,
            fines_applied_silver: applied,
            unpaid_fine_debt_silver: debt,
            nontradable_deducted_silver: 0,
            net_payout_silver: beforeFines - applied,
            fine_reasons: reasons,
        };
    });
    let finesToGuild = finesCollected;
    let finesRedistributed = 0;
    let fineDestination = input.fine_destination;
    let roundingDistributed = weighted.remainder + callerShares.remainder + scoutShares.remainder;
    if (input.fine_destination === "redistribute_to_party" && finesCollected > 0) {
        const eligible = payouts.map((row, index) =>
            row.fines_applied_silver === 0 && row.unpaid_fine_debt_silver === 0 ? shareUnits[index] : 0,
        );
        if (eligible.some(unit => unit > 0)) {
            const redistributed = allocate(finesCollected, eligible);
            payouts.forEach((row, index) => {
                row.fine_bonus_silver = redistributed.shares[index];
                row.net_payout_silver += redistributed.shares[index];
            });
            roundingDistributed += redistributed.remainder;
            finesToGuild = 0;
            finesRedistributed = finesCollected;
        } else
            warnings.push("Todos los participantes ponderados tienen multa. La recaudación pasa al fondo del gremio.");
    }
    const nontradable = new Map<string, number>();
    if (input.deduct_nontradable_silver) {
        for (const [name, amount] of Object.entries(input.nontradable_silver_by_player ?? {})) {
            if (amount < 0) throw new Error("Plata no intercambiable negativa no permitida.");
            const key = auditKey(name);
            nontradable.set(key, (nontradable.get(key) ?? 0) + amount);
        }
    }
    let nontradableToGuild = 0;
    for (const row of payouts) {
        if (row.role === "excluded") continue;
        const key = auditKey(row.player_name);
        const remaining = nontradable.get(key) ?? 0;
        const held = Math.min(remaining, row.net_payout_silver);
        row.nontradable_deducted_silver = held;
        row.net_payout_silver -= held;
        nontradable.set(key, remaining - held);
        nontradableToGuild += held;
    }
    const playersTotal = payouts.reduce((sum, row) => sum + row.net_payout_silver, 0);
    const guildTotal = guildTax + finesToGuild + nontradableToGuild;
    const totalDeductions = expenses + guildTotal;
    if (totalDeductions + playersTotal !== effective) throw new Error("No se pudo cuadrar el total del reparto.");
    if (finesToGuild > 0) fineDestination = "guild_fund";
    const result: SplitResult = {
        session_title: input.session_title,
        activity: input.activity,
        raw_estimated_silver: raw,
        tab_discount_silver: discount,
        tab_discount_bps: tabDiscountBps,
        effective_gross_silver: effective,
        expenses_total_silver: expenses,
        guild_tax_bps: guildTaxBps,
        guild_tax_silver: guildTax,
        uncovered_expenses_silver: uncoveredExpenses,
        caller_bonus_silver: callerBonus,
        scout_bonus_silver: scoutBonus,
        net_after_expenses_silver: effective - expenses,
        total_deductions_silver: totalDeductions,
        scout_count: scouts,
        per_scout_bonus_silver: Math.floor(scoutBonus / Math.max(1, scouts)),
        base_per_person_silver: basePerPerson,
        fixed_pay_total_silver: fixedPay,
        weighted_pool_silver: weightedPool,
        fines_collected_silver: finesCollected,
        fines_to_guild_silver: finesToGuild,
        fines_redistributed_silver: finesRedistributed,
        rounding_remainder_silver: 0,
        rounding_distributed_silver: roundingDistributed,
        total_guild_silver: guildTotal,
        nontradable_to_guild_silver: nontradableToGuild,
        total_players_payout_silver: playersTotal,
        fine_destination: fineDestination,
        payouts,
        warnings,
    };
    const activityLabel = input.activity.replaceAll("_", " ");
    const lines = [
        `## Endurance — Split: **${input.session_title || activityLabel}**`,
        `> Actividad: \`${activityLabel}\``,
        "",
        `Bruto efectivo: ${formatSilver(effective, language)} silver`,
        `Gastos: ${formatSilver(expenses, language)} silver`,
        `Impuesto: ${formatSilver(guildTax, language)} silver`,
        `Total gremio: ${formatSilver(guildTotal, language)} silver`,
        `Total jugadores: ${formatSilver(playersTotal, language)} silver`,
        "",
        ...payouts.map(row => `${row.player_name}: ${formatSilver(row.net_payout_silver, language)} silver`),
    ];
    const csv = [
        "player_name,role,is_fixed_pay,weight_bps,minutes_played,share_ratio_bps,base_payout_silver,role_bonus_silver,fines_applied_silver,unpaid_fine_debt_silver,net_payout_silver",
        ...payouts.map(row =>
            [
                row.player_name,
                row.role,
                row.is_fixed_pay,
                row.weight_bps,
                row.minutes_played,
                row.share_ratio_bps,
                row.base_payout_silver,
                row.role_bonus_silver,
                row.fines_applied_silver,
                row.unpaid_fine_debt_silver,
                row.net_payout_silver,
            ]
                .map(csvField)
                .join(","),
        ),
    ].join("\r\n");
    return { result, discord_markdown: lines.join("\n"), csv, json: JSON.stringify(result, null, 2) };
}

function itemKey(name: string, enchantment: number): string {
    return `${auditKey(name.replace(/\s+\.[1-4]$/, ""))}@${enchantment}`;
}

function statusFor(
    missing: number,
    resolved: number,
    lost: number,
): "missing" | "resolved" | "lost_on_death" | "deposited" {
    return missing > 0 ? "missing" : resolved > 0 ? "resolved" : lost > 0 ? "lost_on_death" : "deposited";
}

export function runWebAudit(input: AuditInput): AuditReport {
    const batches = input.caller_batches ?? [];
    const allEvents = batches.flatMap(batch =>
        (batch.events ?? [])
            .filter(event => event.quantity > 0)
            .map(event => ({ ...event, caller_source: event.caller_source || batch.caller_name })),
    );
    const callerSet = new Set<string>();
    const merged: typeof allEvents = [];
    let deduplicated = 0;
    for (const event of allEvents) {
        callerSet.add(auditKey(event.caller_source || "Caller"));
        const duplicate = merged.find(existing => {
            if (
                auditKey(existing.player) !== auditKey(event.player) ||
                existing.quantity !== event.quantity ||
                existing.enchantment !== event.enchantment
            )
                return false;
            if (auditKey(existing.caller_source) === auditKey(event.caller_source)) return false;
            if (
                itemKey(existing.item_name, existing.enchantment) !== itemKey(event.item_name, event.enchantment) &&
                existing.item_id !== event.item_id
            )
                return false;
            if (existing.quality && event.quality && existing.quality !== event.quality) return false;
            if (existing.epoch_secs != null && event.epoch_secs != null)
                return Math.abs(existing.epoch_secs - event.epoch_secs) <= Math.max(0, input.dedupe_window_secs ?? 5);
            return existing.timestamp === event.timestamp;
        });
        if (duplicate) deduplicated++;
        else merged.push(event);
    }
    const chest = new Map<
        string,
        {
            player: string;
            item: string;
            enchantment: number;
            quality: number;
            deposit: number;
            withdraw: number;
            last: string;
        }
    >();
    for (const entry of input.chest_entries ?? []) {
        const key = `${auditKey(entry.player)}|${itemKey(entry.item_name, entry.enchantment)}|${entry.quality ?? 0}`;
        const row = chest.get(key) ?? {
            player: entry.player,
            item: entry.item_name,
            enchantment: entry.enchantment,
            quality: entry.quality ?? 0,
            deposit: 0,
            withdraw: 0,
            last: "",
        };
        if (entry.amount > 0) row.deposit += entry.amount;
        else if (entry.amount < 0) row.withdraw += Math.abs(entry.amount);
        if (entry.amount < 0 && (!row.last || entry.timestamp > row.last)) row.last = entry.timestamp;
        chest.set(key, row);
    }
    const loot = new Map<
        string,
        {
            player: string;
            item: string;
            itemId: string | null;
            enchantment: number;
            quality: number;
            quantity: number;
            value: number;
            callers: string[];
        }
    >();
    const personal = new Map<string, { player_name: string; bags: number; tomes: number; silver: number }>();
    for (const event of merged) {
        const id = event.item_id ?? "";
        if (/SILVERBAG/i.test(id)) {
            const player = auditKey(event.player);
            const bag = personal.get(player) ?? { player_name: event.player, bags: 0, tomes: 0, silver: 0 };
            const unit = Number(id.match(/SILVERBAG_(\d+)/i)?.[1] ?? 0);
            bag.bags += event.quantity;
            bag.silver += unit * event.quantity;
            personal.set(player, bag);
            continue;
        }
        if (/(?:SKILLBOOK|TOME_)/i.test(id)) {
            const player = auditKey(event.player);
            const bag = personal.get(player) ?? { player_name: event.player, bags: 0, tomes: 0, silver: 0 };
            bag.tomes += event.quantity;
            personal.set(player, bag);
            continue;
        }
        const key = `${auditKey(event.player)}|${itemKey(event.item_name, event.enchantment)}|${event.quality ?? 0}`;
        const row = loot.get(key) ?? {
            player: event.player,
            item: event.item_name,
            itemId: event.item_id,
            enchantment: event.enchantment,
            quality: event.quality ?? 0,
            quantity: 0,
            value: event.estimated_value ?? 0,
            callers: [],
        };
        row.quantity += event.quantity;
        if (!row.itemId && event.item_id) row.itemId = event.item_id;
        if (!row.value && event.estimated_value) row.value = event.estimated_value;
        if (!row.callers.includes(event.caller_source)) row.callers.push(event.caller_source);
        loot.set(key, row);
    }
    const losses = new Map<string, number>();
    for (const loss of input.death_losses ?? []) {
        const key = `${auditKey(loss.player)}|${itemKey(loss.item_name, loss.enchantment)}|${loss.quality ?? 0}`;
        losses.set(key, (losses.get(key) ?? 0) + Math.max(0, loss.quantity));
    }
    const resolutions = new Map<string, { quantity: number; notes: string[] }>();
    for (const resolution of input.resolutions ?? []) {
        if (resolution.quantity <= 0) continue;
        const key = `${auditKey(resolution.player)}|${auditKey(resolution.item_key)}`;
        const row = resolutions.get(key) ?? { quantity: 0, notes: [] };
        row.quantity += resolution.quantity;
        if (resolution.note.trim()) row.notes.push(resolution.note.trim());
        resolutions.set(key, row);
    }
    const prices = new Map(
        Object.entries(input.price_overrides ?? {}).map(([key, value]) => [auditKey(key), Math.max(0, value)]),
    );
    const roster = new Set((input.guild_members ?? []).map(auditKey));
    const playerRows = new Map<string, any>();
    const itemRows: any[] = [];
    const counts = { deposited: 0, lost_on_death: 0, resolved: 0, missing: 0 };
    let totalMissingSilver = 0;
    const addPlayer = (key: string, display: string) => {
        const player = playerRows.get(key) ?? {
            player_name: display,
            in_guild_roster: !roster.size || roster.has(key),
            total_looted: 0,
            total_deposited: 0,
            total_lost_on_death: 0,
            total_resolved: 0,
            total_missing: 0,
            estimated_missing_silver: 0,
            suspicious_withdrawals_count: 0,
            status: "deposited",
        };
        playerRows.set(key, player);
        return player;
    };
    for (const [key, row] of loot) {
        const [playerKey] = key.split("|");
        const chestRow = chest.get(key);
        const deposited = Math.max(0, (chestRow?.deposit ?? 0) - (chestRow?.withdraw ?? 0));
        const coveredByDeposit = Math.min(row.quantity, deposited);
        const afterDeposit = row.quantity - coveredByDeposit;
        const lossKey = `${playerKey}|${itemKey(row.item, row.enchantment)}|${row.quality}`;
        const coveredByDeath = Math.min(afterDeposit, losses.get(lossKey) ?? 0);
        losses.set(lossKey, Math.max(0, (losses.get(lossKey) ?? 0) - coveredByDeath));
        const afterDeath = afterDeposit - coveredByDeath;
        const resolveKeys = [itemKey(row.item, row.enchantment), auditKey(row.item), auditKey(row.itemId ?? "")];
        let coveredByResolution = 0;
        const notes: string[] = [];
        for (const item of resolveKeys) {
            const resolutionKey = `${playerKey}|${item}`;
            const resolution = resolutions.get(resolutionKey);
            if (!resolution || coveredByResolution >= afterDeath) continue;
            const used = Math.min(afterDeath - coveredByResolution, resolution.quantity);
            resolution.quantity -= used;
            coveredByResolution += used;
            notes.push(...resolution.notes);
        }
        const missing = Math.max(0, afterDeath - coveredByResolution);
        const unitValue =
            prices.get(auditKey(row.itemId ?? "")) ?? prices.get(itemKey(row.item, row.enchantment)) ?? row.value;
        const missingValue = missing * unitValue;
        const status = statusFor(missing, coveredByResolution, coveredByDeath);
        counts[status]++;
        totalMissingSilver += missingValue;
        const summary = addPlayer(playerKey, row.player);
        summary.total_looted += row.quantity;
        summary.total_deposited += coveredByDeposit;
        summary.total_lost_on_death += coveredByDeath;
        summary.total_resolved += coveredByResolution;
        summary.total_missing += missing;
        summary.estimated_missing_silver += missingValue;
        summary.status = statusFor(summary.total_missing, summary.total_resolved, summary.total_lost_on_death);
        itemRows.push({
            item_key: itemKey(row.item, row.enchantment),
            player_name: row.player,
            item_name: row.item,
            item_id: row.itemId,
            clearing_sweep: false,
            enchantment: row.enchantment,
            quality: row.quality,
            quantity_looted: row.quantity,
            quantity_deposited: deposited,
            quantity_withdrawn: chestRow?.withdraw ?? 0,
            quantity_lost_on_death: coveredByDeath,
            quantity_resolved: coveredByResolution,
            quantity_missing: missing,
            estimated_unit_value: unitValue,
            estimated_missing_value: missingValue,
            status,
            caller_sources: row.callers,
            notes: notes.length ? notes.join("; ") : null,
        });
    }
    const suspicious: any[] = [];
    for (const [key, row] of chest) {
        if (loot.has(key) || row.withdraw <= row.deposit) continue;
        const missing = row.withdraw - row.deposit;
        const withdrawal = {
            player_name: row.player,
            item_name: row.item,
            item_id: null,
            clearing_sweep: false,
            enchantment: row.enchantment,
            quality: row.quality,
            net_withdrawn: missing,
            timestamp: row.last,
        };
        suspicious.push(withdrawal);
        const [playerKey] = key.split("|");
        const summary = addPlayer(playerKey, row.player);
        summary.suspicious_withdrawals_count++;
        summary.status = "missing";
        if (!merged.length) {
            const price = prices.get(itemKey(row.item, row.enchantment)) ?? 0;
            summary.total_missing += missing;
            summary.estimated_missing_silver += missing * price;
            totalMissingSilver += missing * price;
            counts.missing++;
            itemRows.push({
                item_key: itemKey(row.item, row.enchantment),
                player_name: row.player,
                item_name: row.item,
                item_id: null,
                clearing_sweep: false,
                enchantment: row.enchantment,
                quality: row.quality,
                quantity_looted: 0,
                quantity_deposited: 0,
                quantity_withdrawn: row.withdraw,
                quantity_lost_on_death: 0,
                quantity_resolved: 0,
                quantity_missing: missing,
                estimated_unit_value: price,
                estimated_missing_value: missing * price,
                status: "missing",
                caller_sources: [],
                notes: "Retiro neto sin respaldo",
            });
        }
    }
    itemRows.sort(
        (a, b) =>
            (({ missing: 0, resolved: 1, lost_on_death: 2, deposited: 3 }) as any)[a.status] -
                ({ missing: 0, resolved: 1, lost_on_death: 2, deposited: 3 } as any)[b.status] ||
            b.estimated_missing_value - a.estimated_missing_value ||
            a.player_name.localeCompare(b.player_name),
    );
    const players = [...playerRows.values()].sort(
        (a, b) =>
            b.total_missing - a.total_missing ||
            b.estimated_missing_silver - a.estimated_missing_silver ||
            a.player_name.localeCompare(b.player_name),
    );
    return {
        merge_summary: {
            total_raw_events: allEvents.length,
            deduplicated_events: deduplicated,
            merged_events_count: merged.length,
            callers: [...new Set(allEvents.map(event => event.caller_source))],
        },
        chest_only: merged.length === 0,
        nontradable_by_player: [...personal.values()],
        items: itemRows,
        players,
        suspicious_withdrawals: suspicious,
        counts_by_status: counts,
        total_estimated_missing_silver: totalMissingSilver,
    };
}

export function parseExternalLootLog(raw: string, callerSource: string) {
    const lines = raw
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    if (!lines.length) return { events: [], detected_format: "empty", warnings: [] };
    const delimiter = delimiterFor(lines);
    const first = cells(lines[0], delimiter);
    const names = first.map(headerKey);
    const aliases: Record<string, string> = {
        timestamp: "timestamp",
        timestamp_utc: "timestamp",
        date: "timestamp",
        fecha: "timestamp",
        time: "timestamp",
        player: "player",
        player_name: "player",
        jugador: "player",
        looter: "player",
        member: "player",
        looted_by__name: "player",
        looted_by__guild: "player_guild",
        looted_by__alliance: "player_alliance",
        item_id: "item_id",
        itemid: "item_id",
        unique_name: "item_id",
        item_name: "item",
        item: "item",
        objeto: "item",
        name: "item",
        quality: "quality",
        calidad: "quality",
        enchantment: "enchantment",
        encantamiento: "enchantment",
        quantity: "quantity",
        amount: "quantity",
        cantidad: "quantity",
        qty: "quantity",
        looted_from: "looted_from",
        victim: "looted_from",
        source: "looted_from",
        estimated_value: "value",
        silver_value: "value",
        value: "value",
        valor: "value",
        price: "value",
    };
    const mapped = names.map(name => aliases[name] ?? "");
    const header = mapped.includes("player") && (mapped.includes("item") || mapped.includes("item_id"));
    const get = (row: string[], field: string) => (header ? (row[mapped.indexOf(field)] ?? "") : "");
    const events = [];
    const warnings: string[] = [];
    for (let index = header ? 1 : 0; index < lines.length; index++) {
        const row = cells(lines[index], delimiter);
        let timestamp: string,
            player: string,
            itemId: string | null,
            item: string,
            quantityRaw: string,
            quality: number,
            enchantment: number,
            value: number;
        if (header) {
            timestamp = get(row, "timestamp");
            player = get(row, "player");
            itemId = get(row, "item_id") || null;
            item = get(row, "item") || itemId || "";
            quantityRaw = get(row, "quantity") || "1";
            quality = parseNumber(get(row, "quality")) ?? 0;
            enchantment = enchantmentFrom(itemId ?? item, get(row, "enchantment"));
            value = parseNumber(get(row, "value")) ?? 0;
        } else if (row.length >= 11) {
            timestamp = row[0];
            player = row[3];
            itemId = row[4] || null;
            item = row[5] || itemId || "";
            quantityRaw = row[6] || "1";
            quality = 0;
            enchantment = enchantmentFrom(itemId ?? item, "");
            value = parseNumber(row[10] ?? "") ?? 0;
        } else if (row.length >= 3) {
            [timestamp, player, item] = row;
            quantityRaw = row[3] || "1";
            itemId = row[4] || null;
            quality = parseNumber(row[5] ?? "") ?? 0;
            enchantment = enchantmentFrom(itemId ?? item, row[6] ?? "");
            value = parseNumber(row[7] ?? "") ?? 0;
        } else {
            warnings.push(`Línea ${index + 1}: columnas insuficientes.`);
            continue;
        }
        const quantity = parseNumber(quantityRaw);
        if (!player?.trim() || !item?.trim() || quantity === null || quantity <= 0) {
            warnings.push(`Línea ${index + 1}: datos inválidos.`);
            continue;
        }
        const stamp = normalizedStamp(timestamp ?? "");
        events.push({
            timestamp: stamp,
            epoch_secs: parseDate(stamp) === null ? null : Math.floor(parseDate(stamp)! / 1000),
            player: player.trim(),
            player_guild: header ? get(row, "player_guild") || null : null,
            player_alliance: header ? get(row, "player_alliance") || null : null,
            item_id: itemId,
            item_name: item.trim(),
            enchantment,
            quality: Math.min(5, Math.max(0, quality)),
            quantity,
            looted_from: header ? get(row, "looted_from") || null : null,
            estimated_value: Math.max(0, value),
            caller_source: callerSource.trim() || "Caller-1",
        });
    }
    return { events, detected_format: header ? "generic_csv" : "positional_csv", warnings };
}
