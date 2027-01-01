import type { CatalogItem, Language } from "../types/endurance";
import { parseEnchantmentFromItemId, parseItemTier } from "./albionItems.ts";
import { api } from "./tauri.ts";

export function normalizeSearchText(raw: string): string {
    return raw
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

function damerauLevenshtein(a: string, b: string, maxDist: number): number {
    const lenA = a.length;
    const lenB = b.length;
    if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
    if (lenA === 0) return lenB;
    if (lenB === 0) return lenA;

    let prevPrev = new Int32Array(lenB + 1);
    let prev = new Int32Array(lenB + 1);
    let curr = new Int32Array(lenB + 1);

    for (let j = 0; j <= lenB; j++) prev[j] = j;

    for (let i = 1; i <= lenA; i++) {
        curr[0] = i;
        let rowMin = curr[0];
        const ca = a.charCodeAt(i - 1);

        for (let j = 1; j <= lenB; j++) {
            const cb = b.charCodeAt(j - 1);
            const cost = ca === cb ? 0 : 1;
            let val = prev[j] + 1;
            const ins = curr[j - 1] + 1;
            if (ins < val) val = ins;
            const sub = prev[j - 1] + cost;
            if (sub < val) val = sub;

            if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
                const trans = prevPrev[j - 2] + 1;
                if (trans < val) val = trans;
            }

            curr[j] = val;
            if (val < rowMin) rowMin = val;
        }

        if (rowMin > maxDist) return maxDist + 1;

        const tmp = prevPrev;
        prevPrev = prev;
        prev = curr;
        curr = tmp;
    }

    return prev[lenB];
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
    let i = 0;
    for (let j = 0; j < haystack.length && i < needle.length; j++) {
        if (needle.charCodeAt(i) === haystack.charCodeAt(j)) i += 1;
    }
    return i === needle.length;
}

function tokenizeTarget(norm: string): string[] {
    return norm.split(/[\s\-_'’.]+/).filter(Boolean);
}

function scoreTokenAgainstWord(qt: string, tw: string): number {
    if (tw === qt) return 0;
    if (tw.startsWith(qt)) return 0.15;
    if (tw.includes(qt)) return 0.35;

    const maxDist = qt.length <= 2 ? 0 : qt.length <= 5 ? 1 : 2;
    if (maxDist > 0) {
        const fullDist = damerauLevenshtein(qt, tw, maxDist);
        let prefixDist = maxDist + 1;
        if (tw.length > qt.length) {
            prefixDist = damerauLevenshtein(qt, tw.slice(0, qt.length + maxDist), maxDist);
        }
        const bestDist = Math.min(fullDist, prefixDist);
        if (bestDist <= maxDist) {
            const prefixOnly = fullDist > maxDist;
            return 1.0 + bestDist * 0.8 + (prefixOnly ? 0.15 : 0);
        }
    }

    if (
        qt.length >= 3 &&
        tw.length > 0 &&
        qt.charCodeAt(0) === tw.charCodeAt(0) &&
        tw.length <= qt.length * 2 + 2 &&
        isOrderedSubsequence(qt, tw)
    ) {
        return 2.8 + (tw.length - qt.length) * 0.04;
    }

    return Infinity;
}

function scoreTargetString(rawTarget: string, normQuery: string, queryTokens: string[]): number {
    const normTarget = normalizeSearchText(rawTarget);
    if (!normTarget) return Infinity;

    if (normTarget === normQuery) return 0;
    if (normTarget.startsWith(normQuery)) return 0.5;
    if (normTarget.includes(normQuery)) return 1.2;

    const targetWords = tokenizeTarget(normTarget);
    if (targetWords.length === 0) return Infinity;

    let tokenSum = 0;
    let matchedAll = true;
    for (const qt of queryTokens) {
        let best = Infinity;
        for (const tw of targetWords) {
            const s = scoreTokenAgainstWord(qt, tw);
            if (s < best) best = s;
            if (best === 0) break;
        }
        if (best === Infinity) {
            matchedAll = false;
            break;
        }
        tokenSum += best;
    }

    if (matchedAll) {
        return 1.4 + tokenSum / queryTokens.length;
    }

    if (queryTokens.length === 1) {
        const maxDist = normQuery.length <= 2 ? 0 : normQuery.length <= 5 ? 1 : 2;
        if (maxDist > 0) {
            const dist = damerauLevenshtein(normQuery, normTarget, maxDist);
            if (dist <= maxDist) {
                return 1.6 + dist * 0.85;
            }
        }
    }

    return Infinity;
}

function scoreCatalogItem(item: CatalogItem, normQuery: string, queryTokens: string[], language: Language): number {
    const primaryRaw = language === "es" ? item.name_es : item.name_en;
    const secondaryRaw = language === "es" ? item.name_en : item.name_es;

    const primaryScore = scoreTargetString(primaryRaw, normQuery, queryTokens);
    const secondaryScore = scoreTargetString(secondaryRaw, normQuery, queryTokens) + 0.12;
    const idScore = scoreTargetString(item.item_id, normQuery, queryTokens) + 0.2;
    const aliases = /_MEAL_STEW(?:_|$)/i.test(item.item_id) ? "estofado guiso stew" : "";
    const aliasScore = aliases ? scoreTargetString(aliases, normQuery, queryTokens) + 0.12 : Infinity;

    return Math.min(primaryScore, secondaryScore, idScore, aliasScore);
}

export function sortFuzzyCatalogMatches(
    items: CatalogItem[],
    query: string,
    language: Language,
    limit?: number,
): CatalogItem[] {
    const normQuery = normalizeSearchText(query);
    if (!normQuery) return limit ? items.slice(0, limit) : [...items];
    const queryTokens = normQuery.split(" ").filter(Boolean);

    const scored: { item: CatalogItem; bucket: number; score: number }[] = [];
    for (const item of items) {
        const score = scoreCatalogItem(item, normQuery, queryTokens, language);
        if (Number.isFinite(score)) {
            scored.push({
                item,
                bucket: Math.round(score * 10),
                score,
            });
        }
    }

    scored.sort((a, b) => {
        if (a.bucket !== b.bucket) return a.bucket - b.bucket;

        const tierA = a.item.tier > 0 ? a.item.tier : parseItemTier(a.item.item_id);
        const tierB = b.item.tier > 0 ? b.item.tier : parseItemTier(b.item.item_id);
        const ordTierA = tierA > 0 ? tierA : 99;
        const ordTierB = tierB > 0 ? tierB : 99;
        if (ordTierA !== ordTierB) return ordTierA - ordTierB;

        const nameA = (language === "es" ? a.item.name_es : a.item.name_en).trim();
        const nameB = (language === "es" ? b.item.name_es : b.item.name_en).trim();
        const alphaDiff = nameA.localeCompare(nameB, language);
        if (alphaDiff !== 0) return alphaDiff;

        return parseEnchantmentFromItemId(a.item.item_id) - parseEnchantmentFromItemId(b.item.item_id);
    });

    const ordered = scored.map(entry => entry.item);
    return limit !== undefined ? ordered.slice(0, limit) : ordered;
}

interface AnchorProbe {
    query: string;
    limit: number;
}

function buildAnchorProbes(norm: string): AnchorProbe[] {
    const tokens = norm.split(" ").filter(Boolean);
    const probes: AnchorProbe[] = [];
    const seen = new Set<string>([norm]);

    const addProbe = (q: string, limit: number) => {
        const clean = q.trim();
        if (clean.length < 3 || seen.has(clean) || probes.length >= 5) return;
        seen.add(clean);
        probes.push({ query: clean, limit });
    };

    if (tokens.length === 1) {
        const w = tokens[0];
        if (w.length >= 4) {
            addProbe(w.slice(0, Math.max(3, Math.floor(w.length * 0.55))), 60);
            const suffix = w.slice(Math.floor(w.length * 0.45));
            if (suffix.length >= 3) addProbe(suffix, 60);
            addProbe(w.slice(0, 3), 60);
            if (w.length >= 7) {
                addProbe(w.slice(Math.floor(w.length / 3), Math.ceil((w.length * 2) / 3)), 60);
            }
        }
    } else {
        const longest = [...tokens]
            .filter(t => t.length >= 3)
            .sort((a, b) => b.length - a.length)
            .slice(0, 2);
        for (const tok of longest) {
            addProbe(tok, 60);
        }

        const [first, second] = tokens;
        if (first && second && second.length >= 4) {
            addProbe(`${first} ${second.slice(0, 3)}`, 40);
            addProbe(`${first} ${second.slice(-3)}`, 40);
        }

        const halved = tokens.map(t => (t.length >= 5 ? t.slice(0, Math.ceil(t.length / 2)) : t)).join(" ");
        addProbe(halved, 40);
    }

    return probes;
}

export async function fuzzySearchMarketCatalog(
    query: string,
    tier: number | null,
    limit: number,
    language: Language,
): Promise<CatalogItem[]> {
    const norm = normalizeSearchText(query);
    if (!norm) return [];

    const directLimit = Math.max(limit, 24);
    const directMatches = await api.searchMarketCatalog(query, tier, directLimit);

    const byId = new Map<string, CatalogItem>();
    for (const item of directMatches) {
        byId.set(item.item_id, item);
    }

    if (directMatches.length < Math.min(limit, 8) && norm.length >= 3) {
        const probes = buildAnchorProbes(norm);
        if (probes.length > 0) {
            const probeResults = await Promise.all(
                probes.map(probe =>
                    api.searchMarketCatalog(probe.query, tier, probe.limit).catch(() => [] as CatalogItem[]),
                ),
            );
            for (const batch of probeResults) {
                for (const item of batch) {
                    if (!byId.has(item.item_id)) {
                        byId.set(item.item_id, item);
                    }
                }
            }
        }
    }

    return sortFuzzyCatalogMatches(Array.from(byId.values()), query, language, limit);
}
