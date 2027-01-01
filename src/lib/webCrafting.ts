import type { CatalogItem, CraftingProfitInput, CraftingProfitReport, CraftingRecipe } from "../types/endurance";

type CompactMaterial = { id: string; qty: number; ret: boolean };
type CompactRecipe = { category?: string; amt: number; val: number; foc: number; sil: number; mats: CompactMaterial[] };

let recipesPromise: Promise<Record<string, CompactRecipe>> | null = null;

async function embeddedRecipes(): Promise<Record<string, CompactRecipe>> {
    if (!recipesPromise) {
        recipesPromise = (async () => {
            const { default: url } = await import("../../src-tauri/assets/recipes.json.gz?url");
            const response = await fetch(url);
            if (!response.ok || !response.body) throw new Error("No se pudieron cargar las recetas.");
            const parsed: any = response.headers.get("content-encoding")?.toLowerCase().includes("gzip")
                ? await response.json()
                : await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
            return parsed.items ?? parsed;
        })().catch(error => {
            recipesPromise = null;
            throw error;
        });
    }
    return recipesPromise;
}

export async function getEmbeddedRecipeCount(): Promise<number> {
    return Object.keys(await embeddedRecipes()).length;
}

const BONUS_BY_CATEGORY: Record<string, [string, number, string]> = {
    sword: ["Lymhurst", 15, "Sword"],
    bow: ["Lymhurst", 15, "Bow"],
    arcanestaff: ["Lymhurst", 15, "Arcane Staff"],
    leather_helmet: ["Lymhurst", 15, "Leather Hood"],
    leather_shoes: ["Lymhurst", 15, "Leather Shoes"],
    axe: ["Martlock", 15, "Axe"],
    quarterstaff: ["Martlock", 15, "Quarterstaff"],
    froststaff: ["Martlock", 15, "Frost Staff"],
    plate_shoes: ["Martlock", 15, "Plate Boots"],
    offhand: ["Martlock", 15, "Off-Hand"],
    crossbow: ["Bridgewatch", 15, "Crossbow"],
    dagger: ["Bridgewatch", 15, "Dagger"],
    cursestaff: ["Bridgewatch", 15, "Cursed Staff"],
    plate_armor: ["Bridgewatch", 15, "Plate Armor"],
    cloth_shoes: ["Bridgewatch", 15, "Cloth Sandals"],
    hammer: ["Fort Sterling", 15, "Hammer"],
    spear: ["Fort Sterling", 15, "Spear"],
    holystaff: ["Fort Sterling", 15, "Holy Staff"],
    plate_helmet: ["Fort Sterling", 15, "Plate Helmet"],
    cloth_armor: ["Fort Sterling", 15, "Cloth Robe"],
    mace: ["Thetford", 15, "Mace"],
    naturestaff: ["Thetford", 15, "Nature Staff"],
    firestaff: ["Thetford", 15, "Fire Staff"],
    cloth_helmet: ["Thetford", 15, "Cloth Cowl"],
    leather_armor: ["Thetford", 15, "Leather Jacket"],
    food: ["Caerleon", 15, "Food"],
    tools: ["Caerleon", 15, "Tool"],
    gatherergear: ["Caerleon", 15, "Gathering Gear"],
    knuckles: ["Caerleon", 15, "War Gloves"],
    shapeshifterstaff: ["Caerleon", 15, "Shapeshifter Staff"],
    cape: ["Brecilien", 15, "Cape"],
    bag: ["Brecilien", 15, "Bag"],
    potion: ["Brecilien", 15, "Potion"],
};

const CITY_BONUS: Record<string, [string, number, string]> = {
    METALBAR: ["Thetford", 40, "Refining"],
    PLANKS: ["Fort Sterling", 40, "Refining"],
    CLOTH: ["Lymhurst", 40, "Refining"],
    LEATHER: ["Martlock", 40, "Refining"],
    STONEBLOCK: ["Bridgewatch", 40, "Refining"],
};

function itemNames(itemId: string, catalog: CatalogItem[]) {
    const baseId = itemId.replace(/@[0-4]$/, "");
    const item = catalog.find(entry => entry.item_id === baseId);
    const suffix = itemId.match(/@([1-4])$/)?.[1];
    const fallback = baseId.replace(/^T([1-8])_/, "").replaceAll("_", " ");
    return {
        en: (item?.name_en || fallback) + (suffix ? ` .${suffix}` : ""),
        es: (item?.name_es || fallback) + (suffix ? ` .${suffix}` : ""),
    };
}

export async function getWebCraftingRecipe(
    itemId: string,
    enchantment: number | null | undefined,
    catalog: CatalogItem[],
): Promise<CraftingRecipe | null> {
    const recipes = await embeddedRecipes();
    const baseItemId = itemId
        .trim()
        .toUpperCase()
        .replace(/@[0-4]$/, "")
        .replace(/_LEVEL[1-4]$/, "");
    const level = Math.min(4, Math.max(0, Number(enchantment ?? itemId.match(/@([0-4])$/)?.[1] ?? 0)));
    const targetId = level ? `${baseItemId}@${level}` : baseItemId;
    const compact = recipes[targetId];
    if (!compact?.mats?.length) return null;
    const [nameEn, nameEs] = [itemNames(targetId, catalog).en, itemNames(targetId, catalog).es];
    const bonus =
        BONUS_BY_CATEGORY[(compact.category ?? "").toLowerCase()] ?? CITY_BONUS[baseItemId.replace(/^T[1-8]_/, "")];
    const materials = compact.mats.map(material => {
        const names = itemNames(material.id, catalog);
        return {
            item_id: material.id,
            name_en: names.en,
            name_es: names.es,
            quantity: Math.max(1, material.qty),
            returnable:
                material.ret &&
                !/(?:FISHSAUCE|ALCHEMY_EXTRACT|ARTEFACT|ARTIFACT|JOURNAL|TOME|_BOOK|RUNE|SOUL|RELIC|STONEBLOCK)/i.test(
                    material.id,
                ),
        };
    });
    return await {
        item_id: targetId,
        base_item_id: baseItemId,
        name_en: nameEn,
        name_es: nameEs,
        tier: Number(baseItemId.match(/^T([1-8])_/)?.[1] ?? 0),
        enchantment: level,
        category: bonus?.[2] ?? compact.category ?? "Item",
        bonus_city: bonus?.[0] ?? null,
        bonus_pct: bonus?.[1] ?? 0,
        amount_crafted: Math.max(1, compact.amt),
        item_value: compact.val,
        base_focus_cost: materials.some(material => material.returnable) ? compact.foc : 0,
        silver_cost: Math.max(0, compact.sil),
        materials,
        source: "verified_embedded",
    };
}

const roundFee = (gross: number, basisPoints: number) => Math.floor((gross * basisPoints + 5000) / 10000);
const returnRate = (bonus: number) => (bonus <= 0 ? 0 : (bonus / (100 + bonus)) * 100);

export function calculateWebCraftingProfit(input: CraftingProfitInput): CraftingProfitReport {
    const crafts = Math.max(1, Math.floor(input.crafts));
    const outputUnits = crafts * Math.max(1, Math.floor(input.amount_crafted));
    const canReturn = (material: CraftingProfitInput["materials"][number]) =>
        material.returnable &&
        !/(?:FISHSAUCE|ALCHEMY_EXTRACT|ARTEFACT|ARTIFACT|JOURNAL|TOME|_BOOK|RUNE|SOUL|RELIC|STONEBLOCK)/i.test(
            material.item_id,
        );
    const hasReturnable = input.materials.some(canReturn);
    const city = input.crafting_city.trim();
    const isHideout = city.toLowerCase() === "hideout";
    const royalCities = ["Caerleon", "Bridgewatch", "Fort Sterling", "Lymhurst", "Martlock", "Thetford", "Brecilien"];
    const cityBonusActive = Boolean(input.bonus_city && input.bonus_city.toLowerCase() === city.toLowerCase());
    const power = Math.min(9, Math.max(1, input.ho_power_level ?? 1));
    const quality = Math.min(6, Math.max(1, input.ho_zone_quality ?? 1));
    const generalist = isHideout ? [0, 6, 11, 15, 18, 20, 22, 24, 26][power - 1] : 0;
    const specialist = isHideout && cityBonusActive ? ((power - 1) * 30) / 8 : 0;
    const qualityBonus = isHideout && cityBonusActive ? [0, 1, 6, 11, 16, 21, 26][quality] : 0;
    const bonusWithoutFocus = isHideout
        ? input.bonus_pct === 40
            ? 15 + Math.min(50, input.daily_bonus_pct ?? 0)
            : generalist + specialist + qualityBonus + Math.min(50, input.daily_bonus_pct ?? 0)
        : (royalCities.some(value => value.toLowerCase() === city.toLowerCase()) ? 18 : 0) +
          (cityBonusActive ? input.bonus_pct : 0) +
          Math.min(50, input.daily_bonus_pct ?? 0);
    const baseBonus = Math.max(
        0,
        bonusWithoutFocus -
            (input.island && royalCities.some(value => value.toLowerCase() === city.toLowerCase()) ? 18 : 0),
    );
    const totalBonus = hasReturnable ? baseBonus + (input.use_focus ? 59 : 0) : 0;
    const rrr = !hasReturnable
        ? 0
        : input.rrr_override_pct != null
          ? Math.min(80, Math.max(0, input.rrr_override_pct))
          : returnRate(totalBonus);
    const materials = input.materials.map(material => {
        const returnable = canReturn(material);
        const rawTotal = Math.max(0, material.quantity) * crafts;
        const effective = rawTotal * (returnable ? 1 - rrr / 100 : 1);
        const unitPrice = Math.max(0, material.unit_price_silver);
        return {
            item_id: material.item_id,
            raw_total_qty: rawTotal,
            effective_qty: effective,
            returnable,
            unit_price_silver: unitPrice,
            subtotal_silver: Math.round(effective * unitPrice),
        };
    });
    const materialsCost = materials.reduce((sum, material) => sum + material.subtotal_silver, 0);
    const feePerCraft = Math.round(
        (Math.max(0, input.item_value) * 0.1125 * Math.min(9999, Math.max(0, input.station_fee_per_100))) / 100,
    );
    const stationFee = feePerCraft * crafts;
    const recipeSilver = Math.max(0, input.recipe_silver_cost) * crafts;
    const totalCost = materialsCost + stationFee + recipeSilver;
    const gross = Math.max(0, input.sell_unit_price_silver) * outputUnits;
    const marketBps = input.premium_tax ? 400 : 800;
    const setupBps = input.include_setup_fee ? 250 : 0;
    const feeBps = marketBps + setupBps;
    const taxAndSetup = roundFee(gross, feeBps);
    const netRevenue = gross - taxAndSetup;
    const journalThreshold =
        ({ 4: 3600, 5: 7200, 6: 14400, 7: 28380, 8: 58590 } as Record<number, number>)[input.journal?.tier ?? 0] ?? 0;
    const journalFame = input.journal && journalThreshold ? input.journal.fame_per_craft * crafts : 0;
    const journalYield = journalThreshold ? Math.floor(journalFame / journalThreshold) : 0;
    const journalRemaining = journalThreshold ? journalFame % journalThreshold : 0;
    const journalProfit = input.journal ? (input.journal.filled_price - input.journal.empty_price) * journalYield : 0;
    const required = totalCost - journalProfit;
    const denominator = outputUnits * (10000 - feeBps);
    const breakEven =
        required <= 0 || !denominator ? 0 : Math.max(0, Math.ceil((required * 10000 - 4999) / denominator));
    const netProfit = netRevenue - required;
    const focusPerCraft =
        input.focus_per_craft_override ??
        Math.round(Math.max(0, input.base_focus_cost) * 0.5 ** (input.total_fce / 10000));
    const totalFocus = input.use_focus && hasReturnable ? focusPerCraft * crafts : 0;
    const noFocusCost = input.materials.reduce(
        (sum, material) =>
            sum +
            Math.round(
                Math.max(0, material.quantity * crafts) *
                    (canReturn(material) ? 1 - returnRate(baseBonus) / 100 : 1) *
                    Math.max(0, material.unit_price_silver),
            ),
        0,
    );
    const focusGain = input.use_focus && hasReturnable ? noFocusCost - materialsCost : 0;
    const comparisonProfits = input.comparison_prices.map(price => {
        const comparisonGross = Math.max(0, price) * outputUnits;
        return comparisonGross - roundFee(comparisonGross, feeBps) - required;
    });
    return {
        focus_per_craft: focusPerCraft,
        break_even_sell_price: breakEven,
        journal_fame_threshold: journalThreshold,
        journal_yield: journalYield,
        journal_remaining_fame: journalRemaining,
        journal_profit: journalProfit,
        comparison_profits: comparisonProfits,
        ho_generalist_pct: generalist,
        ho_specialist_pct: specialist,
        ho_quality_pct: qualityBonus,
        crafts,
        total_output_units: outputUnits,
        city_bonus_active: cityBonusActive,
        has_returnable_materials: hasReturnable,
        total_production_bonus_pct: totalBonus,
        effective_rrr_pct: rrr,
        materials_cost_silver: materialsCost,
        station_fee_silver: stationFee,
        recipe_silver_total: recipeSilver,
        total_cost_silver: totalCost,
        gross_revenue_silver: gross,
        market_tax_pct: marketBps / 100,
        setup_fee_pct: setupBps / 100,
        tax_and_setup_silver: taxAndSetup,
        net_revenue_silver: netRevenue,
        net_profit: netProfit,
        net_profit_per_item: outputUnits ? Math.round(netProfit / outputUnits) : 0,
        roi_percent: totalCost ? (netProfit / totalCost) * 100 : 0,
        total_focus_used: totalFocus,
        focus_profit_gain_silver: focusGain,
        silver_per_focus: totalFocus ? focusGain / totalFocus : null,
        materials,
    };
}
