import type { ActivityProfile, AlbionServer, Language } from "../types/whiteledger";

export function formatSilver(amount: number, lang: Language): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  return new Intl.NumberFormat(lang === "es" ? "es-ES" : "en-US").format(safe);
}

export function formatCompactSilver(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(0)}K`;
  return `${sign}${Math.trunc(abs)}`;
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
    americas: { es: "América (NA)", en: "Americas (NA)" },
    europe: { es: "Europa (EU)", en: "Europe (EU)" },
    asia: { es: "Asia (East)", en: "Asia (East)" },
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

export const TEXT = {
  es: {
    appTagline: "Almacenamiento local · Seguro para Albion",
    groupEconomy: "Economía",
    groupOfficers: "Oficiales",
    navAudit: "Auditoría",
    navSplits: "Splits",
    navMarket: "Mercado",
    navGuild: "Gremio",
    navRegears: "Regears",
    navSettings: "Ajustes",
    activeProfile: "Gremio activo",
    copied: "Copiado al portapapeles",

    // Audit View
    auditTitle: "Auditoría de Cofres",
    auditSubtitle:
      "Pega el registro del cofre con Ctrl+V, detecta ítems faltantes o retiros sospechosos y envía los resultados a Splits en un clic.",
    loadWbDemo: "Cargar Demo WB",
    chestLogLabel: "Registro de cofre (Ctrl+V directo — ES / EN)",
    chestLogPlaceholder:
      "Pega aquí el registro copiado del cofre de Albion (Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad)...",
    multiCallerTitle: "Logs de botín multi-caller (Opcional)",
    addCaller: "Añadir caller",
    importCsvFile: "Importar CSV",
    runAuditBtn: "Ejecutar auditoría",
    saveAuditBtn: "Guardar sesión",
    sendToSplitsBtn: "Enviar a Splits",
    depositedValueLabel: "Valor depositado (silver)",
    statusAll: "Todos",
    statusMissing: "Faltante",
    statusDeposited: "Depositado",
    statusLostOnDeath: "Perdido",
    statusResolved: "Resuelto",
    markResolved: "Resolver",
    markLostDeath: "Murió",
    suspiciousWithdrawalsTitle: "Retiros netos sospechosos en el cofre",
    missingSilverEst: "Faltante est.",
    multiCallerMerged: "Fusión multi-caller",
    chartChestStatus: "Estado del cofre",
    chartSilverByPlayer: "Valor estimado por jugador",

    // Splits View
    splitTitle: "Calculadora de Splits",
    splitSubtitle:
      "Configura perfiles de actividad, descuento de tab, scouts de pago fijo, tiempo jugado y multas con cuadre exacto.",
    sessionTitleLabel: "Nombre de la sesión",
    valuationTabDiscount: "Descuento tab",
    valuationManualClosed: "Precio cerrado",
    estimatedTabSilver: "Valor estimado del tab",
    tabDiscountPct: "Descuento tab (%)",
    closedSilver: "Precio cerrado real",
    guildTaxPct: "Impuesto gremio (%)",
    taxBaseLabel: "Base del impuesto",
    taxAfterExpenses: "Tras gastos",
    taxEffectiveGross: "Bruto efectivo",
    fineDestLabel: "Destino de multas",
    fineDestGuild: "Fondo del gremio",
    fineDestParty: "Redistribuir al grupo",
    priorExpenses: "Gastos previos (reparación, mapas, comida)",
    addExpense: "Añadir gasto",
    participantsTitle: "Participantes, scouts y multas",
    addParticipant: "Añadir jugador",
    addScout: "+ Scout (Fijo)",
    calculateSplitBtn: "Calcular split",
    saveSplitBtn: "Calcular y guardar",
    copyDiscord: "Copiar Discord",
    exportCsv: "CSV",
    exportJson: "JSON",
    conservationOk: "Cuadre exacto verificado: 0 silver de diferencia",
    recentSplits: "Splits guardados",
    chartSplitDistribution: "Distribución del reparto",
    chartPayoutPerPlayer: "Pago neto por participante",

    // Market View
    marketTitle: "Mercado Multi-Ciudad",
    marketSubtitle:
      "Compara órdenes de venta, compra, Black Market y tendencia histórica en América, Europa y Asia.",
    searchItemPlaceholder:
      "Buscar objeto en español o inglés (ej. Espada tallada, T8_BAG)...",
    tierLabel: "Tier",
    tierAll: "Todos",
    qualityLabel: "Calidad",
    enchantLabel: "Enc.",
    forceRefresh: "Actualizar en vivo",
    fetchPricesBtn: "Consultar",
    cheapestSell: "Venta más barata",
    bestBuyOrder: "Mejor orden compra",
    blackMarket: "Black Market",
    arbitrageEst: "Margen est.",
    cacheMode: "Caché local",
    liveMode: "En vivo",
    chartCityComparison: "Comparativa por ciudad (Venta vs. Compra)",
    chartPriceHistory: "Tendencia histórica de precio",
    historyNoData:
      "Sin datos históricos recientes para este objeto y calidad en el servidor seleccionado.",

    // Guild Officer Hub View
    guildTitle: "Centro de Oficiales",
    guildSubtitle:
      "Resumen de economía del gremio, reglas predeterminadas, lista de miembros, plantillas de Discord y perfiles compartibles.",
    guildIdentity: "Identidad y servidor del gremio",
    searchKillboardGuild: "Buscar en Killboard",
    syncRosterKillboard: "Sincronizar miembros",
    economyRulesTitle: "Reglas económicas por defecto",
    regearRulesTitle: "Reglas de regear y montos por rol",
    rosterTitle: "Lista de miembros del gremio",
    saveProfileBtn: "Guardar perfil",
    newProfileBtn: "Nuevo perfil",
    exportProfileBtn: "Exportar JSON",
    importProfileBtn: "Importar JSON",
    kpiTrackedSilver: "Silver registrado",
    kpiSavedSplits: "Splits guardados",
    kpiSavedAudits: "Auditorías",
    kpiRosterCount: "Miembros",
    chartActivityBreakdown: "Actividad guardada por contenido",
    discordTemplatesTitle: "Plantillas rápidas de Discord",
    historySummaryTitle: "Historial reciente de actividad",

    // Regears View
    regearsTitle: "Verificación de Regears",
    regearsSubtitle:
      "Busca tu gremio, analiza muertes CTA por ventana UTC, detecta posibles gankeos y aprueba pagos.",
    guildSearchPlaceholder: "Buscar gremio en Killboard (ej. MANDATORY!)...",
    searchGuildBtn: "Buscar",
    noGuildSelectedHelper:
      "Busca y selecciona un gremio arriba para consultar sus muertes recientes en la Killboard.",
    utcPresetsLabel: "Ventana UTC",
    guildIdLabel: "ID de Gremio",
    guildNameLabel: "Nombre de gremio",
    utcStartLabel: "Inicio UTC",
    utcEndLabel: "Fin UTC",
    assistThresholdLabel: "Ayudas mín. CTA",
    fetchKillboardBtn: "Consultar Killboard",
    importKillboardJsonBtn: "Importar JSON",
    gankAlertTag: "Posible gank",
    ctaVerifiedTag: "CTA válido",
    statusPending: "Pendiente",
    statusApproved: "Aprobado",
    statusRejected: "Rechazado",
    statusPaid: "Pagado",
    allRoles: "Todos los roles",
    allStatuses: "Todos los estados",
    chartRoleBreakdown: "Muertes por rol",
    chartCtaVsGank: "CTA válido vs. Posible gank",
    chartUtcTimeline: "Línea temporal de muertes (UTC)",
    kpiEstRegearCost: "Coste regear est.",

    // Settings View (Lean Personal)
    settingsTitle: "Ajustes de la aplicación",
    settingsSubtitle:
      "Preferencias personales de idioma, gestión de caché local e información de la versión.",
    settingsLanguageTitle: "Idioma de la interfaz",
    settingsLanguageDesc:
      "Cambia los textos, formatos numéricos y reportes de Discord entre español e inglés.",
    settingsCacheTitle: "Caché y almacenamiento local",
    settingsCacheDesc:
      "Los precios de mercado y el catálogo de objetos se guardan localmente para responder al instante.",
    clearPriceCacheBtn: "Limpiar caché de precios",
    refreshCatalogBtn: "Actualizar catálogo",
    settingsAboutTitle: "Acerca de WhiteLedger",
    settingsAboutDesc:
      "Compañero de economía y oficiales para Albion Online. Funciona sin overlays, sin lectura de memoria y guardando tus datos únicamente en tu equipo.",
  },
  en: {
    appTagline: "Local storage · Albion-safe",
    groupEconomy: "Economy",
    groupOfficers: "Officers",
    navAudit: "Audit",
    navSplits: "Splits",
    navMarket: "Market",
    navGuild: "Guild",
    navRegears: "Regears",
    navSettings: "Settings",
    activeProfile: "Active guild",
    copied: "Copied to clipboard",

    // Audit View
    auditTitle: "Chest Audit",
    auditSubtitle:
      "Paste the guild chest log with Ctrl+V, flag missing loot or suspicious withdrawals, and send directly to Splits.",
    loadWbDemo: "Load WB Demo",
    chestLogLabel: "Chest log (Direct Ctrl+V — EN / ES)",
    chestLogPlaceholder:
      "Paste the log copied from the Albion guild chest (Date\tPlayer\tItem\tEnchantment\tQuality\tAmount)...",
    multiCallerTitle: "Multi-caller loot logs (Optional)",
    addCaller: "Add caller",
    importCsvFile: "Import CSV",
    runAuditBtn: "Run audit",
    saveAuditBtn: "Save session",
    sendToSplitsBtn: "Send to Splits",
    depositedValueLabel: "Deposited value (silver)",
    statusAll: "All",
    statusMissing: "Missing",
    statusDeposited: "Deposited",
    statusLostOnDeath: "Lost",
    statusResolved: "Resolved",
    markResolved: "Resolve",
    markLostDeath: "Died",
    suspiciousWithdrawalsTitle: "Suspicious net withdrawals detected in chest",
    missingSilverEst: "Est. missing",
    multiCallerMerged: "Multi-caller merge",
    chartChestStatus: "Chest status breakdown",
    chartSilverByPlayer: "Estimated silver value per player",

    // Splits View
    splitTitle: "Split Calculator",
    splitSubtitle:
      "Configure activity presets, tab discount, fixed-pay scouts, time weighting, and fines with exact zero-remainder accounting.",
    sessionTitleLabel: "Session title",
    valuationTabDiscount: "Tab discount",
    valuationManualClosed: "Closed price",
    estimatedTabSilver: "Estimated tab value",
    tabDiscountPct: "Tab discount (%)",
    closedSilver: "Actual closed price",
    guildTaxPct: "Guild tax (%)",
    taxBaseLabel: "Tax base",
    taxAfterExpenses: "After expenses",
    taxEffectiveGross: "Effective gross",
    fineDestLabel: "Fine destination",
    fineDestGuild: "Guild fund",
    fineDestParty: "Redistribute to party",
    priorExpenses: "Prior expenses (repairs, maps, food)",
    addExpense: "Add expense",
    participantsTitle: "Participants, scouts & fines",
    addParticipant: "Add player",
    addScout: "+ Scout (Fixed)",
    calculateSplitBtn: "Calculate split",
    saveSplitBtn: "Calculate & save",
    copyDiscord: "Copy Discord",
    exportCsv: "CSV",
    exportJson: "JSON",
    conservationOk: "Exact balance verified: 0 silver discrepancy",
    recentSplits: "Saved splits",
    chartSplitDistribution: "Split distribution",
    chartPayoutPerPlayer: "Net silver payout per participant",

    // Market View
    marketTitle: "Multi-City Market",
    marketSubtitle:
      "Compare sell orders, buy orders, Black Market, and historical price trends across Americas, Europe, and Asia.",
    searchItemPlaceholder:
      "Search item by name in English or Spanish (e.g. Carving Sword, T8_BAG)...",
    tierLabel: "Tier",
    tierAll: "All",
    qualityLabel: "Quality",
    enchantLabel: "Ench.",
    forceRefresh: "Live refresh",
    fetchPricesBtn: "Fetch",
    cheapestSell: "Cheapest sell",
    bestBuyOrder: "Highest buy",
    blackMarket: "Black Market",
    arbitrageEst: "Est. spread",
    cacheMode: "Local cache",
    liveMode: "Live",
    chartCityComparison: "City comparison (Sell vs. Buy)",
    chartPriceHistory: "Historical price trend",
    historyNoData:
      "No recent price history available for this item and quality on the selected server.",

    // Guild Officer Hub View
    guildTitle: "Officer Hub",
    guildSubtitle:
      "Guild economy overview, default rules, member roster, Discord templates, and shareable guild profiles.",
    guildIdentity: "Guild identity & server",
    searchKillboardGuild: "Search Killboard",
    syncRosterKillboard: "Sync members",
    economyRulesTitle: "Default economy rules",
    regearRulesTitle: "Regear rules & role allowances",
    rosterTitle: "Guild member roster",
    saveProfileBtn: "Save profile",
    newProfileBtn: "New profile",
    exportProfileBtn: "Export JSON",
    importProfileBtn: "Import JSON",
    kpiTrackedSilver: "Tracked silver",
    kpiSavedSplits: "Saved splits",
    kpiSavedAudits: "Saved audits",
    kpiRosterCount: "Roster",
    chartActivityBreakdown: "Saved activity by content type",
    discordTemplatesTitle: "Quick Discord templates",
    historySummaryTitle: "Recent activity history",

    // Regears View
    regearsTitle: "Regear Verifier",
    regearsSubtitle:
      "Search your guild, inspect CTA deaths by UTC window, flag possible ganks, and track regear approvals.",
    guildSearchPlaceholder: "Search guild on Killboard (e.g. MANDATORY!)...",
    searchGuildBtn: "Search",
    noGuildSelectedHelper:
      "Search and select a guild above to query its recent deaths on the Killboard.",
    utcPresetsLabel: "UTC window",
    guildIdLabel: "Guild ID",
    guildNameLabel: "Guild name",
    utcStartLabel: "UTC Start",
    utcEndLabel: "UTC End",
    assistThresholdLabel: "Min CTA assists",
    fetchKillboardBtn: "Fetch Killboard",
    importKillboardJsonBtn: "Import JSON",
    gankAlertTag: "Possible gank",
    ctaVerifiedTag: "CTA valid",
    statusPending: "Pending",
    statusApproved: "Approved",
    statusRejected: "Rejected",
    statusPaid: "Paid",
    allRoles: "All roles",
    allStatuses: "All statuses",
    chartRoleBreakdown: "Deaths by role",
    chartCtaVsGank: "CTA valid vs. Possible gank",
    chartUtcTimeline: "UTC death timeline",
    kpiEstRegearCost: "Est. regear cost",

    // Settings View (Lean Personal)
    settingsTitle: "App Settings",
    settingsSubtitle:
      "Personal language preferences, local cache controls, and version information.",
    settingsLanguageTitle: "Interface language",
    settingsLanguageDesc:
      "Switch labels, number formatting, and Discord reports between Spanish and English.",
    settingsCacheTitle: "Local cache & storage",
    settingsCacheDesc:
      "Market prices and the item catalog are cached locally on your machine for instant lookups.",
    clearPriceCacheBtn: "Clear price cache",
    refreshCatalogBtn: "Refresh item catalog",
    settingsAboutTitle: "About WhiteLedger",
    settingsAboutDesc:
      "Economy and officer companion for Albion Online. Runs with zero overlays, zero memory reading, and keeps all your records stored locally.",
  },
} as const;
