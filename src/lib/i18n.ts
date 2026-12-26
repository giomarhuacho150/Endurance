import type { ActivityProfile, AlbionServer, Language } from "../types/whiteledger";

export function formatSilver(amount: number, lang: Language): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  return new Intl.NumberFormat(lang === "es" ? "es-ES" : "en-US").format(safe);
}

export function activityLabel(activity: ActivityProfile, lang: Language): string {
  const labels: Record<ActivityProfile, { es: string; en: string }> = {
    world_boss: { es: "World Boss (WB)", en: "World Boss (WB)" },
    avalonian: { es: "Avaloniana (Ava)", en: "Avalonian (Ava)" },
    ganking: { es: "Gankeo", en: "Ganking" },
    tracking: { es: "Rastreo", en: "Tracking" },
    static_dungeon: { es: "Estática", en: "Static" },
    zvz: { es: "ZvZ / CTA", en: "ZvZ / CTA" },
  };
  return labels[activity][lang];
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
    battlemount: { es: "Battlemount", en: "Battlemount" },
    unknown: { es: "Sin clasificar", en: "Unknown" },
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
    appTagline: "Guardado local • Seguro para Albion • GPL-3.0",
    navAuditor: "Auditor & Splits",
    navMarket: "Mercado Multi-Ciudad",
    navRegears: "Regears (CTA)",
    navSettings: "Ajustes & Gremio",
    activeProfile: "Perfil activo",
    offlineSqlBadge: "Datos locales • Sin overlays",
    copied: "Copiado al portapapeles",

    // Auditor & Splits
    auditorTitle: "Auditor de Cofres & Calculadora de Splits",
    auditorSubtitle:
      "Paso 1: audita el cofre contra ratas. Paso 2: envía el valor depositado y calcula el reparto exacto.",
    stepAuditTab: "1. Auditar Cofre",
    stepSplitTab: "2. Calculadora de Split",
    loadWbDemo: "Cargar Demo WB",
    chestLogLabel: "Registro de Cofre (Ctrl+V directo — ES / EN)",
    chestLogPlaceholder:
      "Pega aquí el registro copiado del cofre de Albion (Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad)...",
    multiCallerTitle: "Logs Externos Multi-Caller (Opcional — AO Loot Logger / CSV)",
    addCaller: "Añadir Caller",
    importCsvFile: "Importar CSV",
    runAuditBtn: "Ejecutar Auditoría Anti-Ratas",
    saveAuditBtn: "Guardar Sesión",
    sendDepositedToSplitBtn: "Enviar valor depositado al Split →",
    depositedValueLabel: "Valor depositado del cofre (silver)",
    statusAll: "Todos",
    statusMissing: "Faltante",
    statusDeposited: "Depositado",
    statusLostOnDeath: "Perdido al morir",
    statusResolved: "Resuelto",
    markResolved: "Resolver",
    markLostDeath: "Murió",
    suspiciousWithdrawalsTitle: "Retiros netos sospechosos detectados en el cofre",
    missingSilverEst: "Valor faltante est.",
    multiCallerMerged: "Fusión Multi-Caller",

    // Split Panel
    splitTitle: "Calculadora de Splits",
    sessionTitleLabel: "Nombre de la sesión",
    valuationTabDiscount: "Descuento de Tab (-%)",
    valuationManualClosed: "Precio Cerrado Manual",
    estimatedTabSilver: "Valor estimado del tab (silver)",
    tabDiscountPct: "Descuento tab (%)",
    closedSilver: "Precio cerrado real (silver)",
    guildTaxPct: "Impuesto gremio (%)",
    taxBaseLabel: "Base impuesto",
    taxAfterExpenses: "Tras gastos",
    taxEffectiveGross: "Bruto efectivo",
    fineDestLabel: "Destino de multas",
    fineDestGuild: "Fondo del gremio",
    fineDestParty: "Redistribuir al grupo",
    priorExpenses: "Gastos previos (reparación, mapas, comida)",
    addExpense: "Añadir gasto",
    participantsTitle: "Participantes, Roles, Scouts y Multas",
    addParticipant: "Añadir jugador",
    addScout: "+ Scout (Pago fijo)",
    calculateSplitBtn: "Calcular Split",
    saveSplitBtn: "Calcular y Guardar",
    copyDiscord: "Copiar Discord",
    exportCsv: "Exportar CSV",
    exportJson: "Exportar JSON",
    conservationOk: "Cuadre exacto verificado: 0 silver de diferencia",
    recentSplits: "Historial reciente",

    // Market
    marketTitle: "Mercado Multi-Ciudad",
    marketSubtitle:
      "Compara órdenes de venta, compra y Black Market en América, Europa y Asia con caché local.",
    searchItemPlaceholder:
      "Buscar por nombre (ES/EN) o Item ID (ej. Espada tallada, T8_2H_CLEAVER_HELL@2)...",
    tierLabel: "Tier",
    tierAll: "Todos",
    qualityLabel: "Calidad",
    enchantLabel: "Encanto",
    forceRefresh: "Forzar consulta en vivo",
    fetchPricesBtn: "Consultar Precios",
    cheapestSell: "Compra más barata",
    bestBuyOrder: "Mejor orden compra",
    blackMarket: "Black Market",
    arbitrageEst: "Spread / Arbitraje",
    cacheMode: "Caché local",
    liveMode: "Precios en vivo",

    // Regears
    regearsTitle: "Verificación de Regears (CTA)",
    regearsSubtitle:
      "Busca tu gremio, consulta muertes de la Killboard por ventana UTC, detecta gankeos y gestiona el checklist.",
    guildSearchPlaceholder: "Buscar gremio en Killboard (ej. MANDATORY!)...",
    searchGuildBtn: "Buscar gremio",
    noGuildSelectedHelper:
      "Aún no hay un Guild ID válido seleccionado. Busca y elige un gremio arriba (ej. MANDATORY!) para consultar sus muertes reales en la Killboard.",
    utcPresetsLabel: "Ventana rápida UTC",
    guildIdLabel: "Guild ID (Killboard)",
    guildNameLabel: "Nombre de gremio",
    utcStartLabel: "Inicio UTC",
    utcEndLabel: "Fin UTC",
    assistThresholdLabel: "Umbral ayudas CTA",
    fetchKillboardBtn: "Consultar Killboard",
    importKillboardJsonBtn: "Importar JSON offline",
    gankAlertTag: "ALERTA GANKEO",
    ctaVerifiedTag: "CTA",
    statusPending: "Pendiente",
    statusApproved: "Aprobado",
    statusRejected: "Rechazado",
    statusPaid: "Pagado",
    allRoles: "Todos los roles",
    allStatuses: "Todos los estados",

    // Settings
    settingsTitle: "Ajustes & Perfil de Gremio",
    settingsSubtitle:
      "Configura el servidor, reglas económicas, umbrales de regear y comparte perfiles de gremio en JSON.",
    guildIdentity: "Identidad del Gremio y Servidor",
    searchKillboardGuild: "Buscar en Killboard",
    syncRosterKillboard: "Sincronizar miembros",
    economyRulesTitle: "Reglas Económicas por Defecto",
    regearRulesTitle: "Reglas de Regears y Montos por Rol (silver)",
    rosterTitle: "Lista de Miembros del Gremio (Ctrl+V)",
    saveProfileBtn: "Guardar Perfil",
    newProfileBtn: "Nuevo Perfil",
    exportProfileBtn: "Exportar JSON",
    importProfileBtn: "Importar JSON",
  },
  en: {
    appTagline: "Local storage • Albion-safe • GPL-3.0",
    navAuditor: "Auditor & Splits",
    navMarket: "Multi-City Market",
    navRegears: "Regears (CTA)",
    navSettings: "Settings & Guild",
    activeProfile: "Active Profile",
    offlineSqlBadge: "Local data • No overlays",
    copied: "Copied to clipboard",

    // Auditor & Splits
    auditorTitle: "Chest Auditor & Split Calculator",
    auditorSubtitle:
      "Step 1: audit the chest for missing loot. Step 2: send deposited value and calculate the exact split.",
    stepAuditTab: "1. Audit Chest",
    stepSplitTab: "2. Split Calculator",
    loadWbDemo: "Load WB Demo",
    chestLogLabel: "Chest Log (Direct Ctrl+V — EN / ES)",
    chestLogPlaceholder:
      "Paste the log copied from Albion guild chest (Date\tPlayer\tItem\tEnchantment\tQuality\tAmount)...",
    multiCallerTitle: "Multi-Caller External Logs (Optional — AO Loot Logger / CSV)",
    addCaller: "Add Caller",
    importCsvFile: "Import CSV",
    runAuditBtn: "Run Anti-Rats Audit",
    saveAuditBtn: "Save Session",
    sendDepositedToSplitBtn: "Send deposited value to Split →",
    depositedValueLabel: "Deposited chest value (silver)",
    statusAll: "All",
    statusMissing: "Missing",
    statusDeposited: "Deposited",
    statusLostOnDeath: "Lost on Death",
    statusResolved: "Resolved",
    markResolved: "Resolve",
    markLostDeath: "Died",
    suspiciousWithdrawalsTitle: "Suspicious net withdrawals detected in chest tab",
    missingSilverEst: "Est. Missing Value",
    multiCallerMerged: "Multi-Caller Merge",

    // Split Panel
    splitTitle: "Split Calculator",
    sessionTitleLabel: "Session Title",
    valuationTabDiscount: "Tab Discount (-%)",
    valuationManualClosed: "Manual Closed Price",
    estimatedTabSilver: "Estimated tab value (silver)",
    tabDiscountPct: "Tab discount (%)",
    closedSilver: "Actual closed price (silver)",
    guildTaxPct: "Guild tax (%)",
    taxBaseLabel: "Tax base",
    taxAfterExpenses: "After expenses",
    taxEffectiveGross: "Effective gross",
    fineDestLabel: "Fine destination",
    fineDestGuild: "Guild Fund",
    fineDestParty: "Redistribute to Party",
    priorExpenses: "Prior expenses (repairs, maps, consumables)",
    addExpense: "Add Expense",
    participantsTitle: "Participants, Roles, Scouts & Fines",
    addParticipant: "Add Player",
    addScout: "+ Scout (Fixed Pay)",
    calculateSplitBtn: "Calculate Split",
    saveSplitBtn: "Calculate & Save",
    copyDiscord: "Copy Discord",
    exportCsv: "Export CSV",
    exportJson: "Export JSON",
    conservationOk: "Exact balance verified: 0 silver discrepancy",
    recentSplits: "Recent History",

    // Market
    marketTitle: "Multi-City Market",
    marketSubtitle:
      "Compare sell orders, buy orders, and Black Market across Americas, Europe, and Asia with local caching.",
    searchItemPlaceholder:
      "Search by name (EN/ES) or Item ID (e.g. Carving Sword, T8_2H_CLEAVER_HELL@2)...",
    tierLabel: "Tier",
    tierAll: "All",
    qualityLabel: "Quality",
    enchantLabel: "Enchant",
    forceRefresh: "Force live refresh",
    fetchPricesBtn: "Fetch Prices",
    cheapestSell: "Cheapest Sell",
    bestBuyOrder: "Highest Buy Order",
    blackMarket: "Black Market",
    arbitrageEst: "Spread / Arbitrage",
    cacheMode: "Local Cache",
    liveMode: "Live Prices",

    // Regears
    regearsTitle: "CTA Regear Verification",
    regearsSubtitle:
      "Search your guild, query public Killboard deaths by UTC window, flag ganks, and manage your checklist.",
    guildSearchPlaceholder: "Search guild on Killboard (e.g. MANDATORY!)...",
    searchGuildBtn: "Search Guild",
    noGuildSelectedHelper:
      "No valid Guild ID selected yet. Search and pick a guild above (e.g. MANDATORY!) to query its real Killboard deaths.",
    utcPresetsLabel: "Quick UTC window",
    guildIdLabel: "Guild ID (Killboard)",
    guildNameLabel: "Guild Name",
    utcStartLabel: "UTC Start",
    utcEndLabel: "UTC End",
    assistThresholdLabel: "CTA Assist Threshold",
    fetchKillboardBtn: "Fetch Killboard",
    importKillboardJsonBtn: "Import Offline JSON",
    gankAlertTag: "GANK ALERT",
    ctaVerifiedTag: "CTA",
    statusPending: "Pending",
    statusApproved: "Approved",
    statusRejected: "Rejected",
    statusPaid: "Paid",
    allRoles: "All Roles",
    allStatuses: "All Statuses",

    // Settings
    settingsTitle: "Settings & Guild Profile",
    settingsSubtitle:
      "Configure region server, economy rules, regear thresholds, and import/export guild profiles as JSON.",
    guildIdentity: "Guild Identity & Server",
    searchKillboardGuild: "Search Killboard",
    syncRosterKillboard: "Sync Members",
    economyRulesTitle: "Default Economy Rules",
    regearRulesTitle: "Regear Rules & Role Allowances (silver)",
    rosterTitle: "Guild Member Roster (Ctrl+V)",
    saveProfileBtn: "Save Profile",
    newProfileBtn: "New Profile",
    exportProfileBtn: "Export JSON",
    importProfileBtn: "Import JSON",
  },
} as const;
