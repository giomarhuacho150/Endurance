import type { ActivityProfile, AlbionServer, Language } from "../types/pandora";

export function formatSilver(amount: number, lang: Language): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  const sign = safe < 0 ? "-" : "";
  const sep = lang === "es" ? "." : ",";
  const digits = Math.abs(safe).toString();
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep)}`;
}

export function formatCompactSilver(amount: number, lang?: Language): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  const decimalSep = lang === "es" ? "," : ".";
  const fmt = (val: number, maxDecimals: number) =>
    val
      .toFixed(maxDecimals)
      .replace(/\.?0+$/, "")
      .replace(".", decimalSep);

  if (abs >= 1_000_000_000) return `${sign}${fmt(abs / 1_000_000_000, 1)}B`;
  if (abs >= 1_000_000) return `${sign}${fmt(abs / 1_000_000, 1)}M`;
  if (abs >= 1_000) return `${sign}${fmt(abs / 1_000, 1)}K`;
  return `${sign}${Math.trunc(abs)}`;
}

export function formatCompactFame(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    return `${sign}${(abs / 1_000_000_000).toFixed(2).replace(/\.?0+$/, "")}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return `${sign}${Math.trunc(abs)}`;
}

export const ACTIVITY_PARTY_CAP: Record<ActivityProfile, number | null> = {
  world_boss: 10,
  avalonian: 20,
  ganking: 10,
  tracking: 7,
  static_dungeon: 10,
  zvz: null,
};

export function defaultPartySizeForActivity(activity: ActivityProfile): number {
  return ACTIVITY_PARTY_CAP[activity] ?? 20;
}

function normalizeForCompare(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function formatSplitDiscordHeader(
  contentTitle: string,
  activity: ActivityProfile,
  lang: Language,
): string {
  const actLabel = activityLabel(activity, lang);
  const cleanTitle = contentTitle.trim();
  if (!cleanTitle) {
    return `**Pandora · ${actLabel}**`;
  }

  const normTitle = normalizeForCompare(cleanTitle);
  const candidates = [
    activityLabel(activity, "es"),
    activityLabel(activity, "en"),
  ];
  if (activity === "zvz") {
    candidates.push("zvz", "cta");
  }

  const alreadyIncluded = candidates.some((cand) => {
    const normCand = normalizeForCompare(cand);
    return normCand.length > 0 && normTitle.includes(normCand);
  });

  if (alreadyIncluded) {
    return `**Pandora · ${cleanTitle}**`;
  }
  return `**Pandora · ${cleanTitle}** (${actLabel})`;
}

export function activityLabel(activity: ActivityProfile, lang: Language): string {
  const labels: Record<ActivityProfile, { es: string; en: string }> = {
    world_boss: { es: "World Boss", en: "World Boss" },
    avalonian: { es: "Avaloniana", en: "Avalonian" },
    ganking: { es: "Gankeo", en: "Ganking" },
    tracking: { es: "Rastreo", en: "Tracking" },
    static_dungeon: { es: "Estática", en: "Static" },
    zvz: { es: "ZvZ / CTA", en: "ZvZ / CTA" },
  };
  return labels[activity][lang];
}

export function activityShortLabel(activity: string): string {
  switch (activity) {
    case "world_boss":
      return "WB";
    case "avalonian":
      return "Ava";
    case "ganking":
      return "Gank";
    case "tracking":
      return "Track";
    case "static_dungeon":
      return "Static";
    case "zvz":
      return "ZvZ";
    default:
      return activity;
  }
}

export function serverLabel(server: AlbionServer, lang: Language): string {
  const map: Record<AlbionServer, { es: string; en: string }> = {
    americas: { es: "América", en: "Americas" },
    europe: { es: "Europa", en: "Europe" },
    asia: { es: "Asia", en: "Asia" },
  };
  return map[server][lang];
}

export function roleLabel(role: string, lang: Language): string {
  const map: Record<string, { es: string; en: string }> = {
    tank: { es: "Tanque", en: "Tank" },
    healer: { es: "Healer", en: "Healer" },
    support: { es: "Soporte", en: "Support" },
    melee_dps: { es: "DPS Melee", en: "Melee DPS" },
    ranged_dps: { es: "DPS Rango", en: "Ranged DPS" },
    battlemount: { es: "Montura", en: "Mount" },
    unknown: { es: "Otro", en: "Other" },
  };
  return map[role]?.[lang] ?? role;
}

export function qualityLabel(quality: number, lang: Language): string {
  const map: Record<number, { es: string; en: string }> = {
    1: { es: "Normal", en: "Normal" },
    2: { es: "Bueno", en: "Good" },
    3: { es: "Sobresaliente", en: "Outstanding" },
    4: { es: "Excelente", en: "Excellent" },
    5: { es: "Obra maestra", en: "Masterpiece" },
  };
  return map[quality]?.[lang] ?? String(quality);
}

/**
 * Ensures any error or backend string shown in a toast stays 100% gamer-friendly
 * without exposing technical internals.
 */
export function sanitizeUserMessage(raw: string, lang: Language): string {
  const msg = raw.trim();
  if (!msg) return "";

  const lower = msg.toLowerCase();
  if (lower.includes("429") || lower.includes("rate") || lower.includes("límite")) {
    return lang === "es"
      ? "Muchas consultas seguidas. Espera unos segundos."
      : "Too many requests. Please wait a few seconds.";
  }
  if (
    lower.includes("no se encontr") ||
    lower.includes("not found") ||
    lower.includes("ningún jugador")
  ) {
    return lang === "es"
      ? "No encontramos ese personaje en la región elegida. Revisa el nombre o cambia de región."
      : "We couldn't find that character in the selected region. Check the name or switch region.";
  }
  if (
    lower.includes("sqlite") ||
    lower.includes("json") ||
    lower.includes("aodp") ||
    lower.includes("killboard") ||
    lower.includes("api") ||
    lower.includes("parser") ||
    lower.includes("endpoint") ||
    lower.includes("caché") ||
    lower.includes("cache") ||
    lower.includes("http") ||
    lower.includes("reqwest") ||
    lower.includes("timed out") ||
    lower.includes("timeout")
  ) {
    return lang === "es"
      ? "No se pudo actualizar ahora. Inténtalo de nuevo."
      : "Could not refresh right now. Please try again.";
  }
  return msg;
}

export const TEXT = {
  es: {
    navHome: "Inicio",
    navCombatLoot: "CombatLoot",
    navPvpHistory: "Historial PvP",
    navCombats: "Combates",
    navMarket: "Mercado",
    navAudit: "Cofre",
    navSplits: "Reparto",
    navRegears: "Regears",
    navSettings: "Ajustes",
    activeProfile: "Gremio activo",
    copied: "Copiado",

    // Welcome & Home View
    welcomeTitle: "Tu compañero de Albion Online",
    welcomeSubtitle: "Escribe tu personaje y elige tu región para entrar.",
    welcomeRegionLabel: "Región",
    welcomeCheckingBtn: "Verificando personaje...",
    homeSyncBtn: "Actualizar",
    homeChangePlayer: "Cambiar",
    homeNickPlaceholder: "Nombre de tu personaje",
    homeStartBtn: "Entrar",
    homeNoGuild: "Sin gremio",
    homePvpFame: "Fama PvP",
    homePveFame: "Fama PvE",
    homeFameRatio: "Ratio de Fama",
    homeGuildAlliance: "Gremio / Alianza",
    homeAvgIp: "IP medio",
    homeLiveSessionTitle: "Sesión en vivo",
    homeWaitingAlbion: "Esperando partida en Albion",
    homeInMatch: "En partida",
    homeDungeonsCompleted: "Mazmorras completadas",
    homeSessionSilver: "Plata estimada",
    homeSessionTime: "Tiempo de sesión",
    homeResetSession: "Reiniciar",
    homeChestsTitle: "Cofres abiertos",
    homeLootBagsTitle: "Bolsas de botín",
    homeBagsOpened: "Bolsas abiertas",
    homeBagItems: "Objetos",
    homeRunes: "Runas",
    homeSouls: "Almas",
    homeRelics: "Reliquias",
    homeHighlightedLootTitle: "Botín destacado",
    homeHighlightedLootEmpty:
      "Los objetos más valiosos de tus cofres y bolsas aparecerán aquí al jugar.",
    homeSourceChest: "Cofre",
    homeSourceBag: "Bolsa",
    homeTopWeaponsTitle: "Armas más usadas",

    // Combats View
    combatsTitle: "Combates",
    combatsAll: "Todos",
    combatsKills: "Bajas",
    combatsDeaths: "Muertes",

    // Audit View
    auditTitle: "Cofre",
    auditTabImport: "1. Pegar cofre",
    auditTabResults: "2. Revisión",
    loadWbDemo: "Demo",
    chestLogLabel: "Registro del cofre (Ctrl+V)",
    chestLogPlaceholder: "Pega aquí con Ctrl+V el contenido copiado del cofre...",
    multiCallerTitle: "Botín extra",
    addCaller: "Añadir lista",
    importCsvFile: "Importar",
    runAuditBtn: "Comprobar",
    saveAuditBtn: "Guardar",
    sendToSplitsBtn: "Enviar a Reparto",
    depositedValueLabel: "Valor depositado",
    statusAll: "Todos",
    statusMissing: "Faltante",
    statusDeposited: "Depositado",
    statusLostOnDeath: "Perdido",
    statusResolved: "Resuelto",
    markResolved: "Resolver",
    markLostDeath: "Murió",
    suspiciousWithdrawalsTitle: "Retiros sospechosos",
    missingSilverEst: "Faltante est.",

    // Splits View
    splitTitle: "Reparto de botín",
    splitsTabSetup: "1. Datos",
    splitsTabResults: "2. Pagos",
    sessionTitleLabel: "Sesión",
    valuationTabDiscount: "Descuento cofre",
    valuationManualClosed: "Precio cerrado",
    estimatedTabSilver: "Valor estimado",
    tabDiscountPct: "Descuento (%)",
    closedSilver: "Precio cerrado",
    guildTaxPct: "Impuesto gremio (%)",
    taxBaseLabel: "Base impuesto",
    taxAfterExpenses: "Tras gastos",
    taxEffectiveGross: "Total bruto",
    fineDestLabel: "Multas",
    fineDestGuild: "Fondo gremio",
    fineDestParty: "Al grupo",
    priorExpenses: "Gastos previos",
    addExpense: "Añadir gasto",
    participantsTitle: "Participantes",
    addParticipant: "Añadir jugador",
    addScout: "+ Scout",
    calculateSplitBtn: "Calcular",
    saveSplitBtn: "Guardar",
    copyDiscord: "Copiar Discord",
    exportCsv: "Tabla",
    exportJson: "Archivo",
    conservationOk: "Cuadre exacto (0 diferencia)",
    recentSplits: "Repartos guardados",

    // CombatLoot unified
    pasteChestBtn: "Pegar Cofre",
    importLootBtn: "Importar Loot",
    splitLootBtn: "Repartir Loot",
    accumulatedSilver: "Plata acumulada",
    participantsLabel: "Participantes",
    missingLabel: "Faltantes",
    allClearLabel: "Al día",
    colPlayer: "Jugador",
    colDamageHeal: "Daño / Curación",
    colLooted: "Qué looteó",
    colDeposited: "Qué depositó",
    colMissing: "Qué le falta",
    copyTextBtn: "Copiar texto",

    // Market View
    marketTitle: "Mercado",
    marketTabSearch: "Buscador",
    marketTabMarketplace: "Marketplace",
    searchItemPlaceholder: "Buscar objeto o recurso...",
    tierLabel: "Tier",
    tierAll: "Todos",
    searchAllTiersHint: "Todos los tiers",
    tierNarrowingPrefix: "Tier",
    qualityLabel: "Calidad",
    qualityFixedNote: "Calidad fija (Normal)",
    enchantLabel: "Encantamiento",
    enchantLockedNote: "No encantable (.0)",
    forceRefresh: "Actualizar",
    fetchPricesBtn: "Consultar",
    pinItemBtn: "Fijar",
    unpinItemBtn: "Fijado",
    pinnedStripLabel: "Fijados",
    cheapestSell: "Mejor venta",
    bestBuyOrder: "Mejor compra",
    blackMarket: "Black Market",
    arbitrageEst: "Margen est.",
    cacheMode: "Guardado",
    liveMode: "En vivo",
    rateLimitedPill: "Pausa breve · Datos recientes",

    // Guild Officer Hub View
    guildIdentity: "Gremio",
    searchKillboardGuild: "Buscar",
    syncRosterKillboard: "Actualizar miembros",
    economyRulesTitle: "Reglas de botín",
    regearRulesTitle: "Reglas de regear",
    rosterTitle: "Miembros",
    saveProfileBtn: "Guardar",
    newProfileBtn: "Nuevo",
    exportProfileBtn: "Exportar",
    importProfileBtn: "Importar",

    // Regears View
    regearsTitle: "Regears",
    guildSearchPlaceholder: "Buscar gremio...",
    searchGuildBtn: "Buscar",
    noGuildSelectedHelper: "Elige un gremio arriba",
    utcPresetsLabel: "Ventana UTC",
    guildIdLabel: "Código gremio",
    guildNameLabel: "Gremio",
    utcStartLabel: "Inicio UTC",
    utcEndLabel: "Fin UTC",
    assistThresholdLabel: "Ayudas mín.",
    fetchKillboardBtn: "Cargar bajas",
    importKillboardJsonBtn: "Importar",
    gankAlertTag: "Posible gank",
    ctaVerifiedTag: "CTA válido",
    statusPending: "Pendiente",
    statusApproved: "Aprobado",
    statusRejected: "Rechazado",
    statusPaid: "Pagado",
    allRoles: "Todos",
    allStatuses: "Todos",
    kpiEstRegearCost: "Coste est.",

    // Settings View
    settingsTitle: "Ajustes",
    settingsLanguageTitle: "Idioma",
    clearPriceCacheBtn: "Limpiar precios",
    refreshCatalogBtn: "Actualizar objetos",
  },
  en: {
    navHome: "Home",
    navCombatLoot: "CombatLoot",
    navPvpHistory: "PvP History",
    navCombats: "Combats",
    navMarket: "Market",
    navAudit: "Chest",
    navSplits: "Loot Split",
    navRegears: "Regears",
    navSettings: "Settings",
    activeProfile: "Active guild",
    copied: "Copied",

    // Welcome & Home View
    welcomeTitle: "Your Albion Online companion",
    welcomeSubtitle: "Enter your character name and choose your region to continue.",
    welcomeRegionLabel: "Region",
    welcomeCheckingBtn: "Checking character...",
    homeSyncBtn: "Refresh",
    homeChangePlayer: "Switch",
    homeNickPlaceholder: "Your character name",
    homeStartBtn: "Enter",
    homeNoGuild: "No guild",
    homePvpFame: "PvP Fame",
    homePveFame: "PvE Fame",
    homeFameRatio: "Fame Ratio",
    homeGuildAlliance: "Guild / Alliance",
    homeAvgIp: "Avg IP",
    homeLiveSessionTitle: "Live session",
    homeWaitingAlbion: "Waiting for Albion match",
    homeInMatch: "In match",
    homeDungeonsCompleted: "Dungeons completed",
    homeSessionSilver: "Estimated silver",
    homeSessionTime: "Session time",
    homeResetSession: "Reset",
    homeChestsTitle: "Chests opened",
    homeLootBagsTitle: "Loot bags",
    homeBagsOpened: "Bags opened",
    homeBagItems: "Items",
    homeRunes: "Runes",
    homeSouls: "Souls",
    homeRelics: "Relics",
    homeHighlightedLootTitle: "Highlighted loot",
    homeHighlightedLootEmpty:
      "Your most valuable chest and bag drops will appear here as you play.",
    homeSourceChest: "Chest",
    homeSourceBag: "Bag",
    homeTopWeaponsTitle: "Most used weapons",

    // Combats View
    combatsTitle: "Combats",
    combatsAll: "All",
    combatsKills: "Kills",
    combatsDeaths: "Deaths",

    // Audit View
    auditTitle: "Chest",
    auditTabImport: "1. Paste chest",
    auditTabResults: "2. Review",
    loadWbDemo: "Demo",
    chestLogLabel: "Chest activity (Ctrl+V)",
    chestLogPlaceholder: "Paste copied guild chest activity here...",
    multiCallerTitle: "Extra loot",
    addCaller: "Add list",
    importCsvFile: "Import",
    runAuditBtn: "Check",
    saveAuditBtn: "Save",
    sendToSplitsBtn: "Send to Split",
    depositedValueLabel: "Deposited value",
    statusAll: "All",
    statusMissing: "Missing",
    statusDeposited: "Deposited",
    statusLostOnDeath: "Lost",
    statusResolved: "Resolved",
    markResolved: "Resolve",
    markLostDeath: "Died",
    suspiciousWithdrawalsTitle: "Suspicious withdrawals",
    missingSilverEst: "Est. missing",

    // Splits View
    splitTitle: "Loot Split",
    splitsTabSetup: "1. Setup",
    splitsTabResults: "2. Payouts",
    sessionTitleLabel: "Session",
    valuationTabDiscount: "Tab discount",
    valuationManualClosed: "Closed price",
    estimatedTabSilver: "Estimated value",
    tabDiscountPct: "Discount (%)",
    closedSilver: "Closed price",
    guildTaxPct: "Guild tax (%)",
    taxBaseLabel: "Tax base",
    taxAfterExpenses: "After expenses",
    taxEffectiveGross: "Gross total",
    fineDestLabel: "Fines",
    fineDestGuild: "Guild fund",
    fineDestParty: "To party",
    priorExpenses: "Prior expenses",
    addExpense: "Add expense",
    participantsTitle: "Participants",
    addParticipant: "Add player",
    addScout: "+ Scout",
    calculateSplitBtn: "Calculate",
    saveSplitBtn: "Save",
    copyDiscord: "Copy Discord",
    exportCsv: "Table",
    exportJson: "File",
    conservationOk: "Exact balance (0 diff)",
    recentSplits: "Saved splits",

    // CombatLoot unified
    pasteChestBtn: "Paste Chest",
    importLootBtn: "Import Loot",
    splitLootBtn: "Split Loot",
    accumulatedSilver: "Total silver",
    participantsLabel: "Participants",
    missingLabel: "Missing",
    allClearLabel: "All clear",
    colPlayer: "Player",
    colDamageHeal: "Damage / Healing",
    colLooted: "Looted",
    colDeposited: "Deposited",
    colMissing: "Missing",
    copyTextBtn: "Copy text",

    // Market View
    marketTitle: "Market",
    marketTabSearch: "Search",
    marketTabMarketplace: "Marketplace",
    searchItemPlaceholder: "Search item or resource...",
    tierLabel: "Tier",
    tierAll: "All",
    searchAllTiersHint: "All tiers",
    tierNarrowingPrefix: "Tier",
    qualityLabel: "Quality",
    qualityFixedNote: "Fixed quality (Normal)",
    enchantLabel: "Enchantment",
    enchantLockedNote: "Not enchantable (.0)",
    forceRefresh: "Refresh",
    fetchPricesBtn: "Check",
    pinItemBtn: "Pin",
    unpinItemBtn: "Pinned",
    pinnedStripLabel: "Pinned",
    cheapestSell: "Best sell",
    bestBuyOrder: "Best buy",
    blackMarket: "Black Market",
    arbitrageEst: "Est. margin",
    cacheMode: "Saved",
    liveMode: "Live",
    rateLimitedPill: "Brief pause · Recent prices",

    // Guild Officer Hub View
    guildIdentity: "Guild",
    searchKillboardGuild: "Search",
    syncRosterKillboard: "Refresh members",
    economyRulesTitle: "Loot rules",
    regearRulesTitle: "Regear rules",
    rosterTitle: "Members",
    saveProfileBtn: "Save",
    newProfileBtn: "New",
    exportProfileBtn: "Export",
    importProfileBtn: "Import",

    // Regears View
    regearsTitle: "Regears",
    guildSearchPlaceholder: "Search guild...",
    searchGuildBtn: "Search",
    noGuildSelectedHelper: "Pick a guild above",
    utcPresetsLabel: "UTC window",
    guildIdLabel: "Guild code",
    guildNameLabel: "Guild",
    utcStartLabel: "UTC Start",
    utcEndLabel: "UTC End",
    assistThresholdLabel: "Min assists",
    fetchKillboardBtn: "Load deaths",
    importKillboardJsonBtn: "Import",
    gankAlertTag: "Possible gank",
    ctaVerifiedTag: "Valid CTA",
    statusPending: "Pending",
    statusApproved: "Approved",
    statusRejected: "Rejected",
    statusPaid: "Paid",
    allRoles: "All",
    allStatuses: "All",
    kpiEstRegearCost: "Est. cost",

    // Settings View
    settingsTitle: "Settings",
    settingsLanguageTitle: "Language",
    clearPriceCacheBtn: "Clear prices",
    refreshCatalogBtn: "Update items",
  },
} as const;
